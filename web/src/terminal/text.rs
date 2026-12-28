use super::*;
use unicode_width::UnicodeWidthChar;

#[derive(Default)]
pub(crate) struct Search {
    pub(crate) focus: bool,
    pub(super) query: String,
    case_sensitive: bool,
    missed: bool,
}

// Byte offsets into the unwrapped string, one entry per physical row. vt100
// measures columns per Unicode scalar, including zero-width combining marks.
#[derive(Default)]
struct Line {
    text: String,
    rows: Vec<(i32, usize)>,
}

impl Line {
    fn point(&self, offset: usize) -> Point {
        let i = self.rows.partition_point(|&(_, start)| start <= offset) - 1;
        let (row, start) = self.rows[i];
        let col = self.text[start..offset]
            .chars()
            .map(|c| c.width().unwrap_or(1))
            .sum::<usize>();
        (row, col as u16)
    }

    fn range(&self, start: usize, end: usize) -> (Point, Point) {
        let last = self.text[..end]
            .char_indices()
            .rev()
            .find(|(_, c)| c.width() != Some(0))
            .map_or(start, |(i, _)| i.max(start));
        (self.point(start), self.point(last))
    }

    fn word(&self, at: Point) -> Option<(Point, Point)> {
        let i = self.rows.iter().position(|&(row, _)| row == at.0)?;
        let start = self.rows[i].1;
        let end = self.rows.get(i + 1).map_or(self.text.len(), |r| r.1);
        let mut col = 0;
        let (pos, c) = self.text[start..end].char_indices().find(|(_, c)| {
            col += c.width().unwrap_or(1);
            col > usize::from(at.1)
        })?;
        let pos = start + pos;
        // Paths, IP addresses, host:port and dashed filenames are single tokens.
        let boundary = |ch: char| {
            ch.is_whitespace() || "()[]{}<>\"'，。；、,;|=“”‘’".contains(ch) || ch == '\u{60}'
        };
        if c.is_whitespace() {
            return None;
        }
        if boundary(c) {
            return Some((at, at));
        }
        let left = self.text[..pos]
            .rmatch_indices(boundary)
            .next()
            .map_or(0, |(i, ch)| i + ch.len());
        let right = self.text[pos..]
            .find(boundary)
            .map_or(self.text.len(), |i| pos + i);
        Some(self.range(left, right))
    }
}

// Visit whole logical lines in history order without copying the entire screen.
// With a target row, read only the logical line containing the mouse click.
fn lines(screen: &mut vt100::Screen, target: Option<i32>, mut visit: impl FnMut(&Line) -> bool) {
    let saved = screen.scrollback();
    let (rows, cols) = screen.size();
    screen.set_scrollback(usize::MAX);
    let oldest = -(screen.scrollback() as i32);
    let mut row = target.unwrap_or(oldest);
    while row > oldest {
        screen.set_scrollback((1 - row).max(0) as usize);
        if !screen.row_wrapped((row - 1 + screen.scrollback() as i32) as u16) {
            break;
        }
        row -= 1;
    }
    let mut line = Line::default();
    'pages: while row < i32::from(rows) {
        screen.set_scrollback((-row).max(0) as usize);
        let offset = (row + screen.scrollback() as i32) as usize;
        for (index, part) in screen.rows(0, cols).enumerate().skip(offset) {
            line.rows.push((row, line.text.len()));
            line.text.push_str(&part);
            row += 1;
            if !screen.row_wrapped(index as u16) || row == i32::from(rows) {
                if visit(&line) || target.is_some() {
                    break 'pages;
                }
                line.text.clear();
                line.rows.clear();
            }
        }
    }
    screen.set_scrollback(saved);
}

impl Tab {
    pub(super) fn select_at(&mut self, at: Point, whole_line: bool) {
        let mut selected = None;
        lines(self.parser.screen_mut(), Some(at.0), |line| {
            selected = if whole_line && !line.text.is_empty() {
                Some(line.range(0, line.text.len()))
            } else {
                line.word(at)
            };
            true
        });
        (self.anchor, self.end) = selected.unzip();
    }

    pub(super) fn select_all(&mut self) {
        let s = self.parser.screen_mut();
        let saved = s.scrollback();
        let (_, cols) = s.size();
        s.set_scrollback(usize::MAX);
        let first = -(s.scrollback() as i32);
        s.set_scrollback(0);
        let last = s
            .rows(0, cols)
            .enumerate()
            .filter(|(_, text)| !text.is_empty())
            .last();
        s.set_scrollback(saved);
        self.anchor = Some((first, 0));
        self.end = Some((last.map_or(-1, |(i, _)| i as i32).max(first), cols - 1));
    }

    fn find_match(&mut self, query: &str, case: bool, backwards: bool) -> bool {
        if query.is_empty() {
            return false;
        }
        let s = self.parser.screen_mut();
        let top = -(s.scrollback() as i32);
        let pivot = self.anchor.zip(self.end).map(|(a, b)| a.min(b));
        let height = i32::from(s.size().0);
        let mut wrap = None;
        let mut found = None;
        let needle = if case {
            query.to_owned()
        } else {
            query.to_ascii_lowercase()
        };
        lines(s, None, |line| {
            let folded;
            let text = if case {
                &line.text
            } else {
                folded = line.text.to_ascii_lowercase();
                &folded
            };
            for (i, _) in text.match_indices(&needle) {
                let range = line.range(i, i + needle.len());
                if backwards {
                    wrap = Some(range);
                    if range.0 < pivot.unwrap_or((top + height, 0)) {
                        found = Some(range);
                    }
                } else {
                    wrap.get_or_insert(range);
                    if pivot.map_or(range.0 >= (top, 0), |p| range.0 > p) {
                        found = Some(range);
                        return true;
                    }
                }
            }
            false
        });
        let Some((a, b)) = found.or(wrap) else {
            return false;
        };
        self.anchor = Some(a);
        self.end = Some(b);
        if a.0 < top || b.0 >= top + height {
            s.set_scrollback((height / 2 - a.0).max(0) as usize);
        }
        true
    }
}

impl App {
    pub(super) fn find_bar(&mut self, ui: &mut Ui, enabled: bool) {
        let Some(index) = self.current() else { return };
        let state = &mut self.term_search;
        ui.horizontal_wrapped(|ui| {
            ui.label(ic::MAGNIFYING_GLASS);
            let id = ui.make_persistent_id("terminal-find");
            let mut direction = None;
            if enabled && (state.focus || ui.memory(|m| m.has_focus(id))) {
                ui.input_mut(|i| {
                    for key in [Key::Enter, Key::G] {
                        let m = if key == Key::Enter {
                            e::Modifiers::NONE
                        } else {
                            e::Modifiers::COMMAND
                        };
                        if i.consume_key(m | e::Modifiers::SHIFT, key) {
                            direction = Some(true);
                        } else if i.consume_key(m, key) {
                            direction = Some(false);
                        }
                    }
                });
            }
            let edit = ui.add(
                TextEdit::singleline(&mut state.query)
                    .id(id)
                    .desired_width(210.)
                    .hint_text("搜索终端内容"),
            );
            if ui
                .toggle_value(&mut state.case_sensitive, "Aa")
                .on_hover_text("区分大小写")
                .changed()
                || edit.changed()
            {
                state.missed = false;
            }
            if btn(ui, ic::ARROW_UP, "上一个  ⇧↩") {
                direction = Some(true);
            }
            if btn(ui, ic::ARROW_DOWN, "下一个  ↩") {
                direction = Some(false);
            }
            if enabled && (std::mem::take(&mut state.focus) || direction.is_some()) {
                edit.request_focus();
            }
            if let Some(backwards) = direction {
                state.missed = !state.query.is_empty()
                    && !self.tabs[index].find_match(&state.query, state.case_sensitive, backwards);
            }
            if state.missed {
                ui.small("无匹配");
            }
            if ui.button("回到底部").clicked() {
                self.tabs[index].parser.screen_mut().set_scrollback(0);
            }
            if btn(ui, ic::X, "关闭  Esc") {
                self.find = false;
                edit.surrender_focus();
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backwards_find_spans_wrapped_history_and_respects_case() {
        let mut t = Tab::new("t".into(), "name".into(), String::new());
        t.parser.screen_mut().set_size(2, 8);
        t.output("out 中文prod-01\r\nout 中文PROD-01\r\nbefore\r\nafter".as_bytes());
        assert!(t.find_match("中文prod-01", false, true));
        assert_eq!(t.selected(), "中文PROD-01");
        assert!(t.find_match("中文prod-01", true, true));
        assert_eq!(t.selected(), "中文prod-01");
        let offset = t.parser.screen().scrollback();
        assert!(!t.find_match("not found", false, false));
        assert_eq!(t.parser.screen().scrollback(), offset);
    }
}
