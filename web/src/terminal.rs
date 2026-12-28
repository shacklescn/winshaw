use super::*;
use e::Sense;
use e::{Event, FontId, Key, Pos2, Rect};
use vt100::{MouseProtocolEncoding, MouseProtocolMode, Parser};
// Row zero is the first live row. History rows are negative, regardless of the viewport.
type Point = (i32, u16);

pub(super) struct TabDrag {
    id: String,
    grab_x: f32,
}

struct MovingTab {
    from: usize,
    to: usize,
    floating: Rect,
}

impl MovingTab {
    fn position(&self, index: usize, rect: Rect, spacing: f32) -> Rect {
        let shift = self.floating.width() + spacing;
        if index == self.from {
            self.floating
        } else if self.from < index && index <= self.to {
            rect.translate(vec2(-shift, 0.))
        } else if self.to <= index && index < self.from {
            rect.translate(vec2(shift, 0.))
        } else {
            rect
        }
    }
}

pub(super) struct Tab {
    pub id: String,
    pub name: String,
    pub session: String,
    pub parser: Parser,
    pub status: &'static str,
    pub modem: bool,
    pub cancelled: bool,
    anchor: Option<Point>,
    end: Option<Point>,
    pub(super) log: VecDeque<u8>,
}
impl Tab {
    pub fn new(id: String, name: String, session: String) -> Self {
        Self {
            id,
            name,
            session,
            parser: Parser::new(32, 110, 4000),
            status: "连接中",
            modem: false,
            cancelled: false,
            anchor: None,
            end: None,
            log: VecDeque::new(),
        }
    }
    pub fn output(&mut self, bytes: &[u8]) {
        let screen = self.parser.screen_mut();
        let alternate = screen.alternate_screen();
        let offset = screen.scrollback();
        // vt100 advances a nonzero offset as rows enter history. Use one row as
        // a marker even at the live edge so a streaming log follows the selection.
        let tracking = self.anchor.is_some() && !alternate;
        if tracking {
            screen.set_scrollback(1);
        }
        let marker = screen.scrollback();
        self.parser.process(bytes);
        let screen = self.parser.screen_mut();
        if alternate != screen.alternate_screen() {
            self.clear_selection();
        } else if tracking {
            if marker == 0 {
                screen.set_scrollback(usize::MAX);
            }
            let moved = screen.scrollback().saturating_sub(marker);
            screen.set_scrollback(if offset == 0 { 0 } else { offset + moved });
            for point in [&mut self.anchor, &mut self.end].into_iter().flatten() {
                point.0 -= moved as i32;
            }
        }
        self.log.extend(bytes);
        self.log
            .drain(..self.log.len().saturating_sub(4 * 1024 * 1024));
    }
    fn clear_selection(&mut self) {
        self.anchor = None;
        self.end = None;
    }

    fn point(&self, (row, col): (u16, u16)) -> Point {
        let s = self.parser.screen();
        let continuation = s.cell(row, col).is_some_and(|c| c.is_wide_continuation());
        (
            i32::from(row) - s.scrollback() as i32,
            col.saturating_sub(continuation as u16),
        )
    }

    pub fn selected(&mut self) -> String {
        let (Some(a), Some(b)) = (self.anchor, self.end) else {
            return String::new();
        };
        let (a, b) = (a.min(b), a.max(b));
        let s = self.parser.screen_mut();
        let saved = s.scrollback();
        let (rows, cols) = s.size();
        let mut first = a.0;
        let mut text = String::new();
        // Visit each screenful once. A soft wrap at a page boundary is not a newline.
        while first <= b.0 {
            s.set_scrollback((-first).max(0) as usize);
            let top = -(s.scrollback() as i32);
            first = first.max(top);
            let last = b.0.min(top + i32::from(rows) - 1);
            if first > last {
                break;
            }
            let start = if first == a.0 { a.1 } else { 0 };
            let end = if last == b.0 { b.1 + 1 } else { cols };
            let bottom = (last - top) as u16;
            text.push_str(&s.contents_between((first - top) as u16, start, bottom, end));
            if last < b.0 && !s.row_wrapped(bottom) {
                text.push('\n');
            }
            first = last + 1;
        }
        s.set_scrollback(saved);
        text
    }
}
const TERMINAL_BG: Color = Color::from_rgb(18, 20, 20);
const SELECTION_BG: Color = Color::from_rgb(51, 79, 112);

fn ansi(c: vt100::Color, def: Color) -> Color {
    use vt100::Color::*;
    match c {
        Default => def,
        Rgb(r, g, b) => Color::from_rgb(r, g, b),
        Idx(n) if n < 16 => {
            let v = [
                0x2e3436, 0xcc0000, 0x4e9a06, 0xc4a000, 0x3465a4, 0x75507b, 0x06989a, 0xd3d7cf,
                0x555753, 0xef2929, 0x8ae234, 0xfce94f, 0x729fcf, 0xad7fa8, 0x34e2e2, 0xeeeeec,
            ][n as usize];
            Color::from_rgb((v >> 16) as u8, (v >> 8) as u8, v as u8)
        }
        Idx(n) if n >= 232 => Color::from_gray(8 + 10 * (n - 232)),
        Idx(n) => {
            let val = |i: u8| [0, 95, 135, 175, 215, 255][i as usize % 6];
            let n = n - 16;
            Color::from_rgb(val(n / 36), val(n / 6), val(n))
        }
    }
}
fn contrast(f: Color, b: Color) -> Color {
    let lum = |c: Color| (c.r() as i32 * 3 + c.g() as i32 * 6 + c.b() as i32) / 10;
    if b == TERMINAL_BG && lum(f) < 108 {
        // Lift dim ANSI colors without losing their hue on the dark canvas.
        f.lerp_to_gamma(Color::WHITE, 0.28)
    } else if (lum(f) - lum(b)).abs() > 77 {
        f
    } else if lum(b) > 130 {
        Color::from_rgb(13, 23, 41)
    } else {
        Color::WHITE
    }
}
fn keys(events: &[Event], app: bool, paste: bool) -> String {
    let mut s = String::new();
    for event in events {
        match event {
            Event::Text(text) => s.push_str(text),
            Event::Paste(text) => {
                if paste {
                    s.push_str(&format!("\x1b[200~{}\x1b[201~", text.replace('\x1b', "")))
                } else {
                    s.push_str(&text.replace("\r\n", "\n").replace('\n', "\r"))
                }
            }
            Event::Ime(e::ImeEvent::Commit(text)) => s.push_str(text),
            Event::Key {
                key,
                pressed: true,
                modifiers: m,
                ..
            } if !m.mac_cmd => {
                if m.ctrl {
                    let k = key.name().as_bytes();
                    if k.len() == 1 && k[0].is_ascii_alphabetic() {
                        s.push((k[0] & 31) as char);
                        continue;
                    }
                }
                use Key::*;
                s.push_str(match key {
                    Enter => "\r",
                    Backspace => "\x7f",
                    Escape => "\x1b",
                    ArrowUp if app => "\x1bOA",
                    ArrowDown if app => "\x1bOB",
                    ArrowLeft if app => "\x1bOD",
                    ArrowRight if app => "\x1bOC",
                    ArrowUp => "\x1b[A",
                    ArrowDown => "\x1b[B",
                    ArrowLeft => "\x1b[D",
                    ArrowRight => "\x1b[C",
                    Home => "\x1b[H",
                    End => "\x1b[F",
                    Insert => "\x1b[2~",
                    Delete => "\x1b[3~",
                    PageUp => "\x1b[5~",
                    PageDown => "\x1b[6~",
                    F1 => "\x1bOP",
                    F2 => "\x1bOQ",
                    F3 => "\x1bOR",
                    F4 => "\x1bOS",
                    F5 => "\x1b[15~",
                    F6 => "\x1b[17~",
                    F7 => "\x1b[18~",
                    F8 => "\x1b[19~",
                    F9 => "\x1b[20~",
                    F10 => "\x1b[21~",
                    F11 => "\x1b[23~",
                    F12 => "\x1b[24~",
                    _ => "",
                });
            }
            _ => {}
        }
    }
    s
}
impl App {
    fn moving_tab(&mut self, ui: &Ui, slots: &[(Rect, e::Response)]) -> Option<MovingTab> {
        let drag = self.drag.as_ref()?;
        let from = self.tabs.iter().position(|tab| tab.id == drag.id)?;
        let pos = ui.input(|i| i.pointer.interact_pos())?;
        let source = slots[from].0;
        if (pos.y - source.center().y).abs() > source.height() {
            ui.ctx().set_cursor_icon(e::CursorIcon::NotAllowed);
            return None;
        }
        ui.ctx().set_cursor_icon(e::CursorIcon::Grabbing);
        let clip = ui.clip_rect();
        let edge = if pos.x < clip.left() + 22. {
            1.
        } else if pos.x > clip.right() - 22. {
            -1.
        } else {
            0.
        };
        if edge != 0. && ui.input(|i| i.pointer.primary_down()) {
            ui.scroll_with_delta(vec2(edge * 10., 0.));
            ui.ctx().request_repaint();
        }
        let left = (pos.x - drag.grab_x).clamp(
            clip.left(),
            (clip.right() - source.width()).max(clip.left()),
        );
        let floating = source.translate(vec2(left - source.left(), -1.));
        let to = slots
            .iter()
            .enumerate()
            .filter(|(i, (r, _))| *i != from && r.center().x < floating.center().x)
            .count();
        let target = slots[to].0;
        let left = if from < to {
            target.right() - source.width()
        } else {
            target.left()
        };
        let gap = xy(
            target.min,
            left - target.left() + 1.,
            0.,
            source.width() - 2.,
            32.,
        );
        ui.painter()
            .rect_filled(gap, 7., tint(ui).gamma_multiply(0.13));
        ui.painter()
            .rect_filled(xy(gap.min, -2., 3., 3., 26.), 1., tint(ui));
        Some(MovingTab { from, to, floating })
    }

    pub(super) fn terminal_keys(&self, ctx: &Context, raw: &mut e::RawInput) {
        if !self.ready
            || self.file_view
            || !self.dialog.is_empty()
            || !self.alert.is_empty()
            || !self.prompts.is_empty()
            || ctx.wants_keyboard_input()
            || e::Popup::is_any_open(ctx)
            || self
                .current()
                .is_none_or(|i| self.tabs[i].status != "已连接")
        {
            return;
        }
        // egui applies Tab focus traversal before the first widget is drawn.
        // Preserve key ordering by translating in place, before that pass.
        for event in &mut raw.events {
            if let Event::Key {
                key: Key::Tab,
                pressed: true,
                modifiers,
                ..
            } = event
            {
                if !modifiers.command && !modifiers.alt && !modifiers.ctrl {
                    *event = Event::Text(if modifiers.shift { "\x1b[Z" } else { "\t" }.into());
                }
            }
        }
    }

    pub(super) fn tabs_bar(&mut self, ctx: &Context) {
        e::TopBottomPanel::top("tabs")
            .exact_height(43.)
            .frame(Frame::new().fill(chrome(ctx.style().visuals.dark_mode)))
            .show(ctx, |ui| {
                let area = ui.available_rect_before_wrap();
                depth::bar_surface(ui, area, true);
                ui.spacing_mut().item_spacing = vec2(3., 0.);
                let mut plus = false;
                ui.add_space(6.);
                ui.horizontal(|ui| {
                    ui.add_space(10.);
                    ScrollArea::horizontal()
                        .scroll_source(e::scroll_area::ScrollSource::MOUSE_WHEEL)
                        .max_width((area.width() - 88.).max(100.))
                        .scroll_bar_visibility(e::scroll_area::ScrollBarVisibility::AlwaysHidden)
                        .id_salt("tabrail")
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                let mut action = None;
                                let count = self.tabs.len();
                                let mut slots = Vec::with_capacity(count.max(1));
                                for i in 0..count.max(1) {
                                    let tab = self.tabs.get(i);
                                    let name = tab.map(|t| t.name.as_str()).unwrap_or("开始使用");
                                    let w = (ui
                                        .painter()
                                        .layout_no_wrap(
                                            name.into(),
                                            FontId::new(13.5, title_family()),
                                            muted(ui),
                                        )
                                        .size()
                                        .x
                                        + 56.)
                                        .clamp(140., 228.);
                                    let (rect, r) = ui
                                        .allocate_exact_size(vec2(w, 37.), Sense::click_and_drag());
                                    if let Some(tab) = tab {
                                        if r.drag_started_by(e::PointerButton::Primary) {
                                            self.drag = Some(TabDrag {
                                                id: tab.id.clone(),
                                                grab_x: ui.input(|i| {
                                                    i.pointer
                                                        .press_origin()
                                                        .unwrap_or(rect.center())
                                                        .x
                                                }) - rect.left(),
                                            });
                                        }
                                        if self.drag.is_none() && r.hovered() {
                                            ui.ctx().set_cursor_icon(
                                                if ui.input(|i| {
                                                    i.pointer
                                                        .hover_pos()
                                                        .is_some_and(|p| p.x > rect.right() - 25.)
                                                }) {
                                                    e::CursorIcon::PointingHand
                                                } else {
                                                    e::CursorIcon::Grab
                                                },
                                            );
                                        }
                                    }
                                    slots.push((rect, r));
                                }
                                // Keep hit boxes stationary and paint the floating tab last.
                                let moving = self.moving_tab(ui, &slots);
                                let floating = moving.as_ref().map(|m| m.from);
                                let order = (0..slots.len())
                                    .filter(|i| Some(*i) != floating)
                                    .chain(floating);
                                for i in order {
                                    let tab = self.tabs.get(i);
                                    let selected = tab.is_none_or(|t| t.id == self.active);
                                    let name = tab.map(|t| t.name.as_str()).unwrap_or("开始使用");
                                    let (slot, r) = &slots[i];
                                    let rect = moving.as_ref().map_or(*slot, |m| {
                                        m.position(i, *slot, ui.spacing().item_spacing.x)
                                    });
                                    let w = rect.width();
                                    let p = ui.painter_at(rect);
                                    if floating == Some(i) {
                                        let face = rect
                                            .shrink2(vec2(1., 0.))
                                            .with_max_y(rect.bottom() - 5.);
                                        ui.painter().add(
                                            depth::shadow(ui.visuals().dark_mode, 3, 9, 54)
                                                .as_shape(face, 7),
                                        );
                                        p.rect_filled(face, 7., ui.visuals().window_fill);
                                        p.rect_stroke(
                                            face,
                                            7.,
                                            Stroke::new(1.5, tint(ui)),
                                            e::StrokeKind::Inside,
                                        );
                                    } else if selected || r.hovered() {
                                        let face = rect
                                            .shrink2(vec2(1., 0.))
                                            .with_max_y(rect.bottom() - 5.);
                                        if selected {
                                            depth::button(ui, face, Style::Outline, r);
                                            p.rect_filled(
                                                xy(
                                                    face.min,
                                                    11.,
                                                    face.height() - 2.,
                                                    face.width() - 22.,
                                                    2.,
                                                ),
                                                1.,
                                                tint(ui),
                                            );
                                        } else {
                                            p.rect_filled(
                                                face,
                                                7.,
                                                ui.visuals().panel_fill.gamma_multiply(0.65),
                                            );
                                        }
                                    }
                                    let x = rect.right_center() - vec2(15., 2.5);
                                    if let Some(tab) = tab {
                                        depth::indicator(
                                            &p,
                                            rect.left_center() + vec2(15., -2.5),
                                            if tab.status == "已连接" {
                                                GREEN
                                            } else {
                                                muted(ui)
                                            },
                                        );
                                        p.text(
                                            x,
                                            e::Align2::CENTER_CENTER,
                                            ic::X,
                                            FontId::proportional(13.),
                                            muted(ui),
                                        );
                                    } else {
                                        p.text(
                                            rect.left_center() + vec2(20., -2.5),
                                            e::Align2::CENTER_CENTER,
                                            ic::TERMINAL,
                                            FontId::proportional(15.),
                                            ui.visuals().text_color(),
                                        );
                                    }
                                    let start = if tab.is_some() { 26. } else { 36. };
                                    single_line(
                                        ui,
                                        xy(rect.min, start, 0., w - start - 24., 32.),
                                        name,
                                        13.5,
                                        if selected {
                                            ui.visuals().text_color()
                                        } else {
                                            muted(ui)
                                        },
                                        selected,
                                    );
                                    if tab.is_none() {
                                        continue;
                                    }
                                    if r.clicked() {
                                        action = Some((
                                            i,
                                            if r.interact_pointer_pos()
                                                .is_some_and(|p| p.x > x.x - 10.)
                                            {
                                                "关闭"
                                            } else {
                                                "选中"
                                            },
                                        ))
                                    }
                                    r.context_menu(|ui| {
                                        for name in [
                                            "复制标签",
                                            "断开",
                                            "重新连接",
                                            "导出日志",
                                            "属性",
                                            "关闭",
                                            "关闭其他",
                                            "全部关闭",
                                        ] {
                                            if ui.button(name).clicked() {
                                                action = Some((i, name));
                                                ui.close()
                                            }
                                        }
                                    });
                                }
                                let (plus_rect, _) =
                                    ui.allocate_exact_size(vec2(35., 35.), Sense::hover());
                                plus = control(
                                    ui,
                                    plus_rect,
                                    ic::PLUS,
                                    "新建本地终端  ⌘T",
                                    Style::Tool,
                                    17.,
                                )
                                .clicked();
                                if let Some((i, act)) = action {
                                    let id = self.tabs[i].id.clone();
                                    let s = self.session(&self.tabs[i].session);
                                    match act {
                                        "关闭" => self.close(&id),
                                        "复制标签" => self.connect(&s, Some(id)),
                                        "断开" => self.send(json!({"op":"disconnect","tab":id})),
                                        "重新连接" => {
                                            self.select(id);
                                            self.reconnect()
                                        }
                                        "导出日志" => self.io.save(download(
                                            "winshaw.log",
                                            self.tabs[i].log.make_contiguous(),
                                        )),
                                        "属性" => {
                                            if !s.is_null() {
                                                self.open("编辑会话", s)
                                            }
                                        }
                                        "关闭其他" | "全部关闭" => {
                                            let ids: Vec<_> = self
                                                .tabs
                                                .iter()
                                                .filter(|v| v.id != id || act == "全部关闭")
                                                .map(|v| v.id.clone())
                                                .collect();
                                            for key in ids {
                                                self.close(&key)
                                            }
                                        }
                                        _ => self.select(id),
                                    }
                                }
                                if ui.input(|i| !i.pointer.primary_down() || !i.focused) {
                                    if let Some(m) = moving {
                                        if action.is_none()
                                            && m.from != m.to
                                            && ui.input(|i| {
                                                i.focused && i.pointer.primary_released()
                                            })
                                        {
                                            let tab = self.tabs.remove(m.from);
                                            self.tabs.insert(m.to, tab);
                                        }
                                    }
                                    self.drag = None;
                                }
                            });
                        });
                });
                if plus {
                    self.connect(&V::Null, None)
                }
                if !self.tabs.is_empty() {
                    ui.painter().text(
                        area.right_center() - vec2(11., -3.),
                        e::Align2::RIGHT_CENTER,
                        format!(
                            "{} 个在线",
                            self.tabs.iter().filter(|t| t.status == "已连接").count()
                        ),
                        FontId::proportional(11.5),
                        muted(ui),
                    );
                }
            });
        if self.broadcast {
            e::TopBottomPanel::top("broadcast").show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.colored_label(Color::from_rgb(217, 137, 32), "广播已启用");
                    ui.label("输入将同步发送给所有在线终端");
                    if ui.button("停用").clicked() {
                        self.broadcast = false
                    }
                });
            });
        }
    }
    pub(super) fn terminal(&mut self, ui: &mut Ui, enabled: bool) {
        if self.find {
            ui.horizontal(|ui| {
                ui.label(ic::MAGNIFYING_GLASS);
                ui.text_edit_singleline(&mut self.needle);
                if ui.button("查找上一处").clicked() && !self.needle.is_empty() {
                    if let Some(i) = self.current() {
                        let screen = self.tabs[i].parser.screen_mut();
                        let start = screen.scrollback();
                        for offset in start + 1..=4001 {
                            screen.set_scrollback(offset);
                            if screen.scrollback() < offset {
                                screen.set_scrollback(0);
                                break;
                            }
                            if screen.contents().contains(&self.needle) {
                                break;
                            }
                        }
                    }
                }
                if ui.button("回到底部").clicked() {
                    if let Some(i) = self.current() {
                        self.tabs[i].parser.screen_mut().set_scrollback(0)
                    }
                }
                if btn(ui, ic::X, "关闭") {
                    self.find = false
                }
            });
        }
        if self.multiline {
            ui.horizontal(|ui| {
                ui.add(
                    TextEdit::multiline(&mut self.command)
                        .desired_rows(3)
                        .desired_width(ui.available_width() - 110.),
                );
                let sendable = self
                    .draft_target
                    .as_ref()
                    .is_none_or(|id| id == &self.active && !self.broadcast);
                if ui
                    .add_enabled(sendable, Button::new("发送"))
                    .on_disabled_hover_text("请切回原终端并关闭广播")
                    .clicked()
                {
                    self.input(&format!("{}\r", self.command.replace('\n', "\r")));
                    self.draft_target = None;
                    self.command.clear()
                }
                if btn(ui, ic::X, "清空草稿") {
                    self.command.clear();
                    self.multiline = false;
                    self.draft_target = None;
                }
            });
        }
        let area = ui.available_rect_before_wrap();
        let Some(i) = self.current() else { return };
        if let Some(j) = self
            .tabs
            .iter()
            .position(|x| Some(&x.id) == self.split.as_ref())
        {
            let (left, right) = if i < j { (i, j) } else { (j, i) };
            let (a, b) = area.split_left_right_at_fraction(0.5);
            self.draw(ui, left, a, enabled);
            self.draw(ui, right, b, enabled)
        } else {
            self.draw(ui, i, area, enabled)
        }
    }
    fn draw(&mut self, ui: &mut Ui, index: usize, area: Rect, enabled: bool) {
        let size = self.font as f32;
        let font = FontId::monospace(size);
        let w = ui.fonts(|f| f.glyph_width(&font, 'M'));
        let h = (size * 1.30).ceil();
        let header = self.split.is_some() || self.tabs[index].cancelled;
        let inner = Rect::from_min_max(
            area.min + vec2(10., if header { 33. } else { 8. }),
            area.max - vec2(10., 6.),
        );
        let (cols, rows) = (
            (inner.width() / w).clamp(2., 800.) as u16,
            (inner.height() / h).clamp(2., 600.) as u16,
        );
        let id = self.tabs[index].id.clone();
        let r = ui.interact(
            area,
            e::Id::new(("terminal", &id)),
            e::Sense::click_and_drag(),
        );
        if r.clicked() || r.drag_started() {
            self.select(id.clone());
            ui.memory_mut(|m| m.stop_text_input())
        }
        let active = id == self.active;
        let bg = TERMINAL_BG;
        let fg = Color::WHITE;
        let p = ui.painter_at(area);
        p.rect_filled(area, 0., bg);
        let tab = &self.tabs[index];
        // The main toolbar already shows the active host. Identify split panes individually.
        if header {
            let session = self.session(&tab.session);
            let title = if session.is_null() {
                tab.name.clone()
            } else {
                format!("{}@{}", t(&session["username"]), t(&session["host"]))
            };
            let top = area.with_max_y(area.top() + 27.);
            p.hline(
                top.x_range(),
                top.bottom(),
                Stroke::new(1., Color::from_white_alpha(26)),
            );
            let label = if tab.cancelled {
                "已取消连接"
            } else if session.is_null() {
                "本地"
            } else {
                "SSH2"
            };
            let muted = Color::from_gray(185);
            p.text(
                top.right_center() - vec2(10., 0.),
                e::Align2::RIGHT_CENTER,
                label,
                FontId::proportional(12.),
                muted,
            );
            p.with_clip_rect(top.with_max_x(top.right() - 85.)).text(
                top.left_center() + vec2(10., 0.),
                e::Align2::LEFT_CENTER,
                title,
                FontId::monospace(12.),
                muted,
            );
        }
        if self.split.is_some() {
            p.rect_stroke(
                area,
                0.,
                Stroke::new(1., if active { BLUE } else { DIM }),
                e::StrokeKind::Inside,
            );
        }
        // A cancelled reconnect must leave the previous terminal output usable.
        if tab.cancelled && tab.log.is_empty() && inner.height() > 108. && inner.width() > 140. {
            let center = inner.center() - vec2(0., 10.);
            let compact = inner.height() < 190.;
            if !compact {
                let icon = center - vec2(0., 54.);
                p.circle_filled(icon, 25., Color::from_rgb(53, 66, 74));
                p.text(
                    icon,
                    e::Align2::CENTER_CENTER,
                    ic::PLUGS,
                    FontId::proportional(26.),
                    Color::from_rgb(168, 196, 221),
                );
            }
            p.text(
                center - vec2(0., if compact { 15. } else { 5. }),
                e::Align2::CENTER_CENTER,
                "已取消连接",
                FontId::proportional(17.),
                fg,
            );
            let rect = Rect::from_center_size(
                center + vec2(0., if compact { 24. } else { 40. }),
                vec2(116., 34.),
            );
            let retry = ui
                .interact(rect, ui.id().with(("retry-login", &id)), Sense::click())
                .on_hover_cursor(e::CursorIcon::PointingHand);
            depth::button(ui, rect, Style::Primary, &retry);
            p.text(
                rect.center(),
                e::Align2::CENTER_CENTER,
                format!("{}  重新连接", ic::ARROW_CLOCKWISE),
                FontId::proportional(13.5),
                Color::WHITE,
            );
            if enabled && retry.clicked() {
                self.select(id);
                self.reconnect();
            }
            return;
        }
        let arrows = self.state()["settings"]["terminalWheelSendsArrows"] == true;
        let mut input = String::new();
        let mut zoom = 0;
        let tab = &mut self.tabs[index];
        if tab.parser.screen().size() != (rows, cols) {
            tab.clear_selection();
            tab.parser.screen_mut().set_size(rows, cols);
            self.io
                .send(json!({"op":"resize","tab":id,"rows":rows,"cols":cols}));
        }
        let cell = |pos: Pos2| {
            (
                ((pos.y - inner.top()) / h).clamp(0., (rows - 1) as f32) as u16,
                ((pos.x - inner.left()) / w).clamp(0., (cols - 1) as f32) as u16,
            )
        };
        let primary = e::PointerButton::Primary;
        let held = r.is_pointer_button_down_on() && ui.input(|i| i.pointer.primary_down());
        if enabled
            && (held && ui.input(|i| i.pointer.primary_pressed())
                || r.drag_started_by(primary) && tab.anchor.is_none())
        {
            if let Some(pos) = ui.input(|i| i.pointer.press_origin()) {
                tab.anchor = Some(tab.point(cell(pos)));
                tab.end = None;
            }
        }
        let mut copy = false;
        r.context_menu(|ui| {
            if ui.button("复制选区").clicked() {
                copy = true;
                ui.close()
            }
            if ui.button("粘贴").clicked() {
                ui.ctx().send_viewport_cmd(e::ViewportCommand::RequestPaste);
                ui.close()
            }
            if ui.button("回到底部").clicked() {
                tab.parser.screen_mut().set_scrollback(0);
                ui.close()
            }
        });
        let mut scrolled = false;
        if enabled && (r.hovered() || held) {
            ui.ctx().set_cursor_icon(e::CursorIcon::Text);
            let (dy, ctrl, time, pos) = ui.input(|i| {
                (
                    i.raw_scroll_delta.y,
                    i.modifiers.ctrl || i.modifiers.command,
                    i.time,
                    i.pointer.hover_pos().unwrap_or_default(),
                )
            });
            if dy != 0. {
                let s = tab.parser.screen_mut();
                if ctrl {
                    if time - self.zoom_time > 0.09 {
                        zoom = dy.signum() as i16;
                        self.zoom_time = time;
                    }
                } else if s.mouse_protocol_mode() != MouseProtocolMode::None {
                    let (y, x) = cell(pos);
                    let code = if dy > 0. { 64 } else { 65 };
                    if s.mouse_protocol_encoding() == MouseProtocolEncoding::Sgr {
                        input = format!("\x1b[<{code};{};{}M", x + 1, y + 1)
                    } else if x < 95 && y < 95 {
                        input = format!(
                            "\x1b[M{}{}{}",
                            (code + 32) as u8 as char,
                            (x + 33) as u8 as char,
                            (y + 33) as u8 as char
                        )
                    }
                } else if s.alternate_screen() {
                    if arrows {
                        input.push_str(if dy > 0. { "\x1b[A" } else { "\x1b[B" })
                    }
                } else {
                    let shift = dy.signum() * (dy.abs() / h).ceil().clamp(1., 30.);
                    s.set_scrollback((s.scrollback() as f32 + shift).max(0.) as usize);
                    scrolled = true;
                }
            }
        }
        if enabled
            && tab.anchor.is_some()
            && (r.dragged_by(primary)
                || r.drag_stopped_by(primary)
                || held && (scrolled || tab.end.is_some()))
        {
            if let Some(pos) = ui.input(|i| i.pointer.interact_pos()) {
                tab.end = Some(tab.point(cell(pos)));
            }
        }
        if r.clicked() && (tab.end.is_none() || ui.input(|i| i.pointer.primary_pressed())) {
            tab.clear_selection();
        }
        let s = tab.parser.screen();
        let accepts_keys = enabled && active && !ui.ctx().wants_keyboard_input();
        if accepts_keys {
            ui.input(|i| {
                if i.events.contains(&Event::Copy) {
                    copy = true
                }
                input.push_str(&keys(
                    &i.events,
                    s.application_cursor(),
                    s.bracketed_paste(),
                ));
            });
            ui.output_mut(|o| {
                o.ime = Some(e::output::IMEOutput {
                    rect: area,
                    cursor_rect: Rect::from_min_size(
                        inner.min
                            + vec2(
                                s.cursor_position().1 as f32 * w,
                                s.cursor_position().0 as f32 * h,
                            ),
                        vec2(w, h),
                    ),
                })
            });
        }
        if copy {
            let text = tab.selected();
            if !text.is_empty() {
                ui.ctx().copy_text(text)
            }
        }
        let s = tab.parser.screen();
        let (cy, cx) = s.cursor_position();
        let cursor = active && !s.hide_cursor() && s.scrollback() == 0 && tab.status == "已连接";
        let filled = accepts_keys && ui.input(|i| i.focused);
        let cx = cx.min(cols - 1);
        let selection = tab.anchor.zip(tab.end).map(|(a, b)| (a.min(b), a.max(b)));
        for row in 0..rows {
            let logical_row = i32::from(row) - s.scrollback() as i32;
            let mut line = String::new();
            let mut from = 0;
            let mut prev = fg;
            let draw_run = |text: &str, start: u16, color: Color| {
                if !text.trim().is_empty() {
                    p.text(
                        inner.min + vec2(start as f32 * w, (row as f32 + 0.5) * h),
                        e::Align2::LEFT_CENTER,
                        text,
                        font.clone(),
                        color,
                    );
                }
            };
            for col in 0..cols {
                let Some(c) = s.cell(row, col) else { continue };
                if c.is_wide_continuation() {
                    continue;
                }
                let mut f = ansi(
                    match c.fgcolor() {
                        vt100::Color::Idx(n @ 0..=7) if c.bold() => vt100::Color::Idx(n + 8),
                        color => color,
                    },
                    fg,
                );
                let mut b = ansi(c.bgcolor(), bg);
                if c.inverse() {
                    std::mem::swap(&mut f, &mut b)
                }
                if selection
                    .is_some_and(|(a, b)| a <= (logical_row, col) && (logical_row, col) <= b)
                {
                    b = SELECTION_BG;
                    f = fg;
                }
                let at_cursor = cursor && row == cy && (col == cx || c.is_wide() && col + 1 == cx);
                if at_cursor && filled {
                    b = fg;
                    f = bg;
                }
                f = contrast(f, b);
                let pos = inner.min + vec2(w * col as f32, h * row as f32);
                let rect = Rect::from_min_size(pos, vec2(if c.is_wide() { 2. * w } else { w }, h));
                if b != bg {
                    p.rect_filled(rect, 0., b);
                }
                if at_cursor && !filled {
                    p.rect_stroke(rect, 0., Stroke::new(1., fg), e::StrokeKind::Inside);
                }
                if c.underline() {
                    p.line_segment(
                        [rect.left_bottom(), rect.right_bottom()],
                        Stroke::new(1., f),
                    );
                }
                if f != prev || c.is_wide() || !c.contents().is_ascii() {
                    draw_run(&line, from, prev);
                    line.clear();
                    from = col;
                    prev = f;
                }
                if c.is_wide() || !c.contents().is_ascii() {
                    draw_run(c.contents(), col, f);
                    from = col + if c.is_wide() { 2 } else { 1 };
                } else if c.contents().is_empty() {
                    line.push(' ')
                } else {
                    line.push_str(c.contents())
                }
            }
            draw_run(&line, from, prev);
        }
        if s.scrollback() > 0 && !held {
            let rect =
                Rect::from_center_size(inner.right_bottom() - vec2(21., 21.), vec2(30., 30.));
            let back = ui
                .interact(rect, r.id.with("bottom"), Sense::click())
                .on_hover_cursor(e::CursorIcon::PointingHand)
                .on_hover_text("回到底部");
            p.circle_filled(
                rect.center(),
                15.,
                if back.hovered() {
                    SELECTION_BG
                } else {
                    Color::from_rgb(47, 53, 56)
                },
            );
            p.circle_stroke(
                rect.center(),
                15.,
                Stroke::new(1., Color::from_white_alpha(64)),
            );
            p.text(
                rect.center(),
                e::Align2::CENTER_CENTER,
                ic::ARROW_DOWN,
                FontId::proportional(16.),
                fg,
            );
            if enabled && back.clicked() {
                tab.parser.screen_mut().set_scrollback(0)
            }
        }
        if !input.is_empty() {
            self.input(&input)
        }
        if zoom != 0 {
            self.zoom(zoom)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    struct NoIo;
    impl Transport for NoIo {
        fn send(&mut self, _: V) {}
        fn poll(&mut self) -> Option<V> {
            None
        }
        fn pick(&mut self, _: &str) {}
        fn save(&mut self, _: V) {}
    }
    fn fixture() -> (App, Context) {
        let ctx = Context::default();
        let cc = eframe::CreationContext::_new_kittest(ctx.clone());
        let mut app = App::new(&cc, Box::new(NoIo), false);
        app.ready = true;
        for id in ["a", "b", "c"] {
            let mut t = Tab::new(id.into(), id.into(), String::new());
            t.status = "已连接";
            app.tabs.push(t);
        }
        app.active = "b".into();
        (app, ctx)
    }
    fn frame(app: &mut App, ctx: &Context, events: Vec<Event>) -> e::FullOutput {
        let mut raw = e::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(640., 280.))),
            events,
            ..Default::default()
        };
        app.terminal_keys(ctx, &mut raw);
        ctx.run(raw, |ctx| {
            app.shortcuts(ctx);
            app.tabs_bar(ctx);
            e::CentralPanel::default().show(ctx, |ui| app.terminal(ui, true));
        })
    }
    fn button(x: f32, y: f32, pressed: bool) -> Event {
        Event::PointerButton {
            pos: e::pos2(x, y),
            button: e::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        }
    }
    #[test]
    fn held_wheel_extends_selection_and_release_freezes_clipboard() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        for n in 0..70 {
            app.tabs[1].output(format!("line{n:02}\r\n").as_bytes());
        }
        frame(&mut app, &ctx, vec![button(180., 235., true)]);
        frame(&mut app, &ctx, vec![Event::PointerMoved(e::pos2(19., 95.))]);
        let wheel = |dy| Event::MouseWheel {
            unit: e::MouseWheelUnit::Point,
            delta: vec2(0., dy),
            modifiers: Default::default(),
        };
        frame(&mut app, &ctx, vec![wheel(500.)]);
        frame(&mut app, &ctx, vec![button(19., 95., false)]);
        let expected = app.tabs[1].selected();
        assert!(expected.lines().count() > 30, "{expected}");
        frame(&mut app, &ctx, vec![wheel(-500.)]);
        let result = frame(&mut app, &ctx, vec![Event::Copy]);
        assert!(result
            .platform_output
            .commands
            .iter()
            .any(|c| matches!(c, e::OutputCommand::CopyText(text) if text == &expected)));
    }

    #[test]
    fn moving_tab_opens_a_gap_before_release_and_escape_cancels() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        frame(&mut app, &ctx, vec![button(60., 23., true)]);
        let held = frame(
            &mut app,
            &ctx,
            vec![Event::PointerMoved(e::pos2(385., 23.))],
        );
        assert_eq!(held.platform_output.cursor_icon, e::CursorIcon::Grabbing);
        assert_eq!(app.tabs[0].id, "a");
        frame(&mut app, &ctx, vec![button(385., 23., false)]);
        assert_eq!(app.tabs[2].id, "a");
        assert_eq!(app.active, "b");
        frame(&mut app, &ctx, vec![button(380., 23., true)]);
        frame(&mut app, &ctx, vec![Event::PointerMoved(e::pos2(60., 23.))]);
        frame(
            &mut app,
            &ctx,
            vec![Event::Key {
                key: Key::Escape,
                pressed: true,
                physical_key: None,
                repeat: false,
                modifiers: Default::default(),
            }],
        );
        frame(&mut app, &ctx, vec![button(60., 23., false)]);
        assert_eq!(app.tabs[2].id, "a");
    }

    #[test]
    fn selection_preserves_soft_wrap_wide_cells_and_streamed_lines() {
        let mut tab = Tab::new("t".into(), "x".into(), "".into());
        tab.parser.screen_mut().set_size(2, 6);
        tab.output("中abcd123456789\r\n  abc".as_bytes());
        tab.parser.screen_mut().set_scrollback(2);
        tab.anchor = Some(tab.point((0, 1)));
        tab.parser.screen_mut().set_scrollback(0);
        tab.end = Some(tab.point((1, 3)));
        tab.output(b"\r\nmore\r\nmore");
        assert_eq!(tab.selected(), "中abcd123456789\n  ab");
        assert_eq!(tab.parser.screen().scrollback(), 0);
    }

    #[test]
    fn preserve_order_and_leave_tab_to_focused_editors() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        let tab = |shift| Event::Key {
            key: Key::Tab,
            pressed: true,
            physical_key: None,
            repeat: false,
            modifiers: e::Modifiers {
                shift,
                ..Default::default()
            },
        };
        let mut raw = e::RawInput {
            events: vec![Event::Text("ls".into()), tab(false), tab(false), tab(true)],
            ..Default::default()
        };
        app.terminal_keys(&ctx, &mut raw);
        assert_eq!(keys(&raw.events, false, false), "ls\t\t\x1b[Z");
        assert!(matches!(raw.events[1], Event::Text(_)));
        raw.events = vec![tab(false)];
        ctx.memory_mut(|m| m.request_focus(e::Id::new("find")));
        app.terminal_keys(&ctx, &mut raw);
        assert_eq!(raw.events, vec![tab(false)]);
    }

    #[test]
    fn selection_keeps_history_in_both_directions() {
        let mut tab = Tab::new("t".into(), "x".into(), "".into());
        tab.parser.screen_mut().set_size(3, 12);
        for n in 0..10 {
            tab.output(format!("日志{n}\r\n").as_bytes());
        }
        tab.anchor = Some(tab.point((1, 4)));
        tab.parser.screen_mut().set_scrollback(7);
        tab.end = Some(tab.point((0, 0)));
        let expected = (1..=9)
            .map(|n| format!("日志{n}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(tab.selected(), expected);
        assert_eq!(tab.parser.screen().scrollback(), 7);
        std::mem::swap(&mut tab.anchor, &mut tab.end);
        tab.parser.screen_mut().set_scrollback(0);
        assert_eq!(tab.selected(), expected);
    }

    #[test]
    fn long_command_and_resize() {
        let mut tab = Tab::new("t".into(), "x".into(), "".into());
        tab.parser.screen_mut().set_size(25, 130);
        let line = format!("{}tar zxvf Packages/offline_pkg.tar.gz - ", "x".repeat(74));
        tab.output(line.as_bytes());
        assert_eq!(
            tab.parser.screen().cursor_position(),
            (0, line.len() as u16)
        );
        assert_ne!(
            contrast(Color::BLUE, Color::from_rgb(0, 95, 0)),
            Color::BLUE
        );
    }
}
