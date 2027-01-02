use super::*;
use e::emath::GuiRounding;
use e::Sense;
use e::{Event, FontId, Key, Pos2, Rect};
use vt100::{MouseProtocolEncoding, MouseProtocolMode, Parser};
const PANE_TITLE_HEIGHT: f32 = 27.;
mod layout;
pub(super) use layout::{Layout, SplitStep};
mod text;
pub(super) use text::Search;
// Row zero is the first live row. History rows are negative, regardless of the viewport.
type Point = (i32, u16);

#[derive(Clone, Copy, PartialEq)]
enum TabAction {
    Select,
    Duplicate,
    Disconnect,
    Reconnect,
    ExportLog,
    Properties,
    Close,
    CloseOthers,
    CloseAll,
}

fn tab_context_menu(r: &e::Response, tab: &Tab, count: usize, current: bool) -> Option<TabAction> {
    use menu::Item;
    use TabAction::*;
    let shortcut = if current && r.ctx.os() == e::os::OperatingSystem::Mac {
        "⌘W"
    } else {
        ""
    };
    let items = [
        Item::new(Duplicate, "复制会话", ic::COPY_SIMPLE),
        Item::new(Disconnect, "断开", ic::PLUGS).enabled(tab.status != "已断开"),
        Item::new(Reconnect, "重新连接", ic::ARROWS_CLOCKWISE),
        Item::new(ExportLog, "导出日志", ic::FILE_ARROW_DOWN).group(),
        Item::new(Properties, "属性", ic::SLIDERS_HORIZONTAL).enabled(!tab.session.is_empty()),
        Item::new(Close, "关闭", ic::X).group().shortcut(shortcut),
        Item::new(CloseOthers, "关闭其他", ic::TABS).enabled(count > 1),
        Item::new(CloseAll, "全部关闭", ic::X_CIRCLE).destructive(),
    ];
    menu::show(r, e::Id::new(("tab-menu", &tab.id)), r.into(), &items)
}

pub(super) struct TabDrag {
    id: String,
    origin: Pos2,
    grab_x: Option<f32>, // None when dragging a pane title instead of a tab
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
    selection_pointer: Option<Pos2>,
    pub(super) log: VecDeque<u8>,
}
impl Tab {
    pub fn new(id: String, name: String, session: String) -> Self {
        Self {
            id,
            name,
            session,
            parser: Parser::new(32, 110, 20_000),
            status: "连接中",
            modem: false,
            cancelled: false,
            anchor: None,
            end: None,
            selection_pointer: None,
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
        self.selection_pointer = None;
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
// Only transform standalone local file URLs. Never rewrite a shell command
// (e.g. curl file:///...), append a newline, or send a Finder drop to SSH.
fn path_argument(path: &str) -> Option<String> {
    if !path.starts_with('/') || path.chars().any(char::is_control) {
        return None;
    }
    if path
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b"/._-+:,@".contains(&c))
    {
        Some(path.to_owned())
    } else {
        Some(format!("'{}'", path.replace('\'', r"'\''")))
    }
}

fn file_url_argument(text: &str) -> Option<String> {
    let rest = text.strip_prefix("file://")?;
    let path = rest.strip_prefix("localhost/").map(|v| format!("/{v}"));
    let raw = path.as_deref().unwrap_or(rest);
    if raw.contains(['?', '#']) || raw.starts_with("//") {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .ok()?;
    path_argument(&decoded)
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
            } if m.mac_cmd && !m.shift && !m.alt && !m.ctrl => s.push_str(match key {
                Key::ArrowLeft => "\x01",
                Key::ArrowRight => "\x05",
                Key::Backspace => "\x15",
                _ => "",
            }),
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
                    ArrowLeft if m.alt => "\x1bb",
                    ArrowRight if m.alt => "\x1bf",
                    Backspace if m.alt => "\x1b\x7f",
                    Delete if m.alt => "\x1bd",
                    PageUp | PageDown if m.shift => "",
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
        let grab_x = drag.grab_x?;
        let from = self.tabs.iter().position(|tab| tab.id == drag.id)?;
        let pos = ui.input(|i| i.pointer.interact_pos())?;
        let (source, r) = &slots[from];
        // A quick drag can move and release in a single frame without egui
        // reporting drag_started. Keep ordinary clicks out of drag handling.
        let quick_drop = ui.input(|i| i.pointer.primary_released())
            && pos.distance(drag.origin) > ui.ctx().options(|o| o.input_options.max_click_dist);
        if !(r.dragged() || r.drag_stopped() || quick_drop) {
            return None;
        }
        if pos.y >= source.bottom() || pos.y < source.top() - 15. {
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
        let left = (pos.x - grab_x).clamp(
            clip.left(),
            (clip.right() - source.width()).max(clip.left()),
        );
        let floating = source.translate(vec2(left - source.left(), -1.));
        // Hit test the original slots. A wide floating tab clamped to the
        // left edge can never move its center past a narrower first tab.
        let x = pos.x.clamp(clip.left(), clip.right().max(clip.left()));
        let to = slots
            .partition_point(|(rect, _)| rect.right() + ui.spacing().item_spacing.x * 0.5 < x)
            .min(slots.len() - 1);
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

    pub(super) fn terminal_keys(&mut self, ctx: &Context, raw: &mut e::RawInput) {
        if !self.ready
            || self.file_view
            || !self.dialog.is_empty()
            || !self.alert.is_empty()
            || !self.prompts.is_empty()
            || ctx.wants_keyboard_input()
            || e::Popup::is_any_open(ctx)
            || self.current().is_none()
        {
            return;
        }
        // Reserve terminal commands before egui navigates focus on Tab and arrows.
        raw.events.retain_mut(|event| {
            let Some(index) = self.current() else {
                return true;
            };
            let tab = &mut self.tabs[index];
            let connected = tab.status == "已连接";
            if let Event::Paste(text) = event {
                if connected && !self.web && !self.broadcast && tab.session.is_empty() {
                    if let Some(path) = file_url_argument(text) {
                        *text = path;
                    }
                }
                return true;
            }
            let Event::Key {
                key,
                pressed: true,
                modifiers: m,
                physical_key,
                ..
            } = event
            else {
                return true;
            };
            let bracket = physical_key.unwrap_or(*key);
            if (*key == Key::Tab && m.ctrl && !m.mac_cmd && !m.alt)
                || (m.mac_cmd && m.shift && matches!(bracket, Key::OpenBracket | Key::CloseBracket))
            {
                let prev = if *key == Key::Tab {
                    m.shift
                } else {
                    bracket == Key::OpenBracket
                };
                let count = self.tabs.len();
                let next = (index + if prev { count - 1 } else { 1 }) % count;
                self.select(self.tabs[next].id.clone());
                return false;
            }
            let cmd = m.mac_cmd && !m.alt && !m.ctrl && !m.shift;
            if cmd && *key == Key::A {
                tab.select_all();
                return false;
            }
            let screen = tab.parser.screen_mut();
            let page = usize::from(screen.size().0.saturating_sub(1));
            let offset = match key {
                Key::ArrowUp if cmd => Some(usize::MAX),
                Key::ArrowDown if cmd => Some(0),
                Key::PageUp if m.shift => Some(screen.scrollback() + page),
                Key::PageDown if m.shift => Some(screen.scrollback().saturating_sub(page)),
                _ => None,
            };
            if let Some(offset) = offset {
                screen.set_scrollback(offset);
                return false;
            }
            if connected && *key == Key::Tab && !m.command && !m.alt && !m.ctrl {
                *event = Event::Text(if m.shift { "\x1b[Z" } else { "\t" }.into());
            }
            true
        });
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
                let show_restore = self.split.is_some() && !self.file_view;
                let restore =
                    Rect::from_center_size(area.right_center() - vec2(54., -1.), vec2(92., 29.));
                let returning = self.rail_drop(ui, area, restore);
                let reserve = if show_restore { 184. } else { 88. };
                ui.add_space(6.);
                ui.horizontal(|ui| {
                    ui.add_space(10.);
                    ScrollArea::horizontal()
                        .scroll_source(e::scroll_area::ScrollSource::MOUSE_WHEEL)
                        .max_width((area.width() - reserve).max(100.))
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
                                        if r.is_pointer_button_down_on()
                                            && ui.input(|i| i.pointer.primary_pressed())
                                        {
                                            let origin = ui
                                                .input(|i| i.pointer.press_origin())
                                                .unwrap_or(rect.center());
                                            self.drag = Some(TabDrag {
                                                id: tab.id.clone(),
                                                origin,
                                                grab_x: Some(origin.x - rect.left()),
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
                                let moving = if returning.is_some() {
                                    None
                                } else {
                                    self.moving_tab(ui, &slots)
                                };
                                let mut groups = HashMap::new();
                                if let Some(layout) = &self.split {
                                    layout.numbers(&mut 0, &mut groups);
                                }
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
                                        let dot = rect.left_center() + vec2(15., -2.5);
                                        let status = if tab.status == "已连接" {
                                            GREEN
                                        } else {
                                            muted(ui)
                                        };
                                        if let Some(n) = groups.get(tab.id.as_str()) {
                                            p.rect_filled(
                                                Rect::from_center_size(dot, vec2(18., 18.)),
                                                5.,
                                                tint(ui).gamma_multiply(0.13),
                                            );
                                            p.text(
                                                dot,
                                                e::Align2::CENTER_CENTER,
                                                n,
                                                FontId::monospace(11.),
                                                menu::active_ink(ui),
                                            );
                                            p.circle_filled(dot + vec2(7., 7.), 2.6, status);
                                        } else {
                                            depth::indicator(&p, dot, status);
                                        }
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
                                    let Some(tab) = tab else { continue };
                                    if r.clicked() && moving.is_none() {
                                        let act = if r
                                            .interact_pointer_pos()
                                            .is_some_and(|p| p.x > x.x - 10.)
                                        {
                                            TabAction::Close
                                        } else {
                                            TabAction::Select
                                        };
                                        action = Some((i, act));
                                    }
                                    if let Some(act) = tab_context_menu(r, tab, count, selected) {
                                        action = Some((i, act));
                                    }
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
                                        TabAction::Close => self.close(&id),
                                        TabAction::Duplicate => self.connect(&s, Some(id)),
                                        TabAction::Disconnect => {
                                            self.send(json!({"op":"disconnect","tab":id}))
                                        }
                                        TabAction::Reconnect => {
                                            self.select(id);
                                            self.reconnect()
                                        }
                                        TabAction::ExportLog => self.io.save(download(
                                            "winshaw.log",
                                            self.tabs[i].log.make_contiguous(),
                                        )),
                                        TabAction::Properties => {
                                            if !s.is_null() {
                                                self.open("编辑会话", s)
                                            }
                                        }
                                        TabAction::CloseOthers | TabAction::CloseAll => {
                                            let ids: Vec<_> = self
                                                .tabs
                                                .iter()
                                                .filter(|v| {
                                                    v.id != id || act == TabAction::CloseAll
                                                })
                                                .map(|v| v.id.clone())
                                                .collect();
                                            for key in ids {
                                                self.close(&key)
                                            }
                                        }
                                        TabAction::Select => self.select(id),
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
                                    // The terminal receives off-strip drops after the panels
                                    // have established their exact bounds for this frame.
                                    if self.file_view
                                        || action.is_some()
                                        || !ui.input(|i| {
                                            i.focused
                                                && i.pointer.primary_released()
                                                && i.pointer
                                                    .interact_pos()
                                                    .is_some_and(|p| p.y >= area.bottom())
                                        })
                                    {
                                        self.drag = None;
                                    }
                                }
                            });
                        });
                });
                if plus {
                    self.connect(&V::Null, None)
                }
                if !self.tabs.is_empty() {
                    ui.painter().text(
                        area.right_center() - vec2(reserve - 77., -3.),
                        e::Align2::RIGHT_CENTER,
                        format!(
                            "{} 个在线",
                            self.tabs.iter().filter(|t| t.status == "已连接").count()
                        ),
                        FontId::proportional(11.5),
                        muted(ui),
                    );
                }
                if show_restore {
                    self.restore_control(ui, area, restore, returning);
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
            // Keep the PTY dimensions fixed while searching. Shrinking a vt100
            // screen to make room for a toolbar would truncate the bottom rows.
            let area = ui.available_rect_before_wrap().shrink(9.);
            e::Area::new(e::Id::new("terminal-search"))
                .order(e::Order::Foreground)
                .pivot(e::Align2::RIGHT_TOP)
                .fixed_pos(area.right_top())
                .movable(false)
                .show(ui.ctx(), |ui| {
                    Frame::popup(ui.style()).show(ui, |ui| {
                        ui.set_max_width((area.width() - 18.).clamp(140., 530.));
                        self.find_bar(ui, enabled);
                    });
                });
        }
        if !self.assistant_preview(ui, enabled) && self.multiline {
            ui.horizontal(|ui| {
                ui.add(
                    TextEdit::multiline(&mut self.command)
                        .desired_rows(3)
                        .desired_width(ui.available_width() - 110.),
                );
                if ui.button("发送").clicked() {
                    self.input(&format!("{}\r", self.command.replace('\n', "\r")));
                    self.command.clear()
                }
                if btn(ui, ic::X, "清空草稿") {
                    self.command.clear();
                    self.multiline = false;
                }
            });
        }
        let area = ui.available_rect_before_wrap();
        self.draw_layout(ui, area, enabled);
    }
    fn draw(&mut self, ui: &mut Ui, index: usize, area: Rect, enabled: bool, number: usize) {
        let size = self.font as f32;
        let font = FontId::monospace(size);
        // egui rounds each glyph advance to physical pixels in a text run.
        // The hit grid, selection, caret and PTY must all use that same step.
        let dpi = ui.ctx().pixels_per_point();
        let w = ui.fonts(|f| f.glyph_width(&font, 'M')).round_to_pixels(dpi);
        let h = (size * 1.30).ceil();
        let header = self.split.is_some() || self.tabs[index].cancelled;
        let inner = Rect::from_min_max(
            (area.min + vec2(10., if header { 33. } else { 8. })).round_to_pixels(dpi),
            area.max - vec2(10., 6.),
        );
        let (cols, rows) = (
            (inner.width() / w).clamp(2., 800.) as u16,
            (inner.height() / h).clamp(2., 600.) as u16,
        );
        let id = self.tabs[index].id.clone();
        let mut body = area;
        let top = area.with_max_y((area.top() + PANE_TITLE_HEIGHT).min(area.bottom()));
        if self.split.is_some() {
            body = area.with_min_y(top.bottom());
            let title = ui
                .interact(
                    top,
                    e::Id::new(("pane-title", &id)),
                    Sense::click_and_drag(),
                )
                .on_hover_cursor(e::CursorIcon::Grab);
            if enabled
                && title.is_pointer_button_down_on()
                && ui.input(|i| i.pointer.primary_pressed())
            {
                self.drag = Some(TabDrag {
                    id: id.clone(),
                    origin: ui
                        .input(|i| i.pointer.press_origin())
                        .unwrap_or(top.center()),
                    grab_x: None,
                });
            }
        }
        let r = ui.interact(
            body,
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
                format!(
                    "{}   ·   {}@{}",
                    tab.name,
                    t(&session["username"]),
                    t(&session["host"])
                )
            };
            let split = self.split.is_some();
            if split {
                let badge = top.left_center() + vec2(18., 0.);
                let base = if active {
                    Color::from_rgb(32, 53, 84)
                } else {
                    Color::from_rgb(33, 39, 47)
                };
                p.rect_filled(top, 0., base);
                p.rect_filled(
                    Rect::from_center_size(badge, vec2(20., 18.)),
                    5.,
                    if active {
                        BLUE
                    } else {
                        Color::from_rgb(64, 75, 90)
                    },
                );
                p.text(
                    badge,
                    e::Align2::CENTER_CENTER,
                    number,
                    FontId::monospace(11.5),
                    Color::WHITE,
                );
            }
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
            let trailing = if tab.cancelled { 85. } else { 51. };
            p.with_clip_rect(top.with_max_x(top.right() - trailing))
                .text(
                    top.left_center() + vec2(if split { 36. } else { 10. }, 0.),
                    e::Align2::LEFT_CENTER,
                    title,
                    FontId::proportional(12.5),
                    if active {
                        Color::WHITE
                    } else {
                        Color::from_gray(205)
                    },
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
        let mut auto_copy = self.state()["settings"]["terminalCopyOnSelect"] == true;
        let mut input = String::new();
        let mut zoom = 0;
        let tab = &mut self.tabs[index];
        if tab.parser.screen().size() != (rows, cols) {
            tab.resize(rows, cols);
            self.io
                .send(json!({"op":"resize","tab":id,"rows":rows,"cols":cols}));
        }
        let cell = |pos: Pos2| {
            (
                ((pos.y - inner.top()) / h).clamp(0., (rows - 1) as f32) as u16,
                ((pos.x - inner.left()) / w).clamp(0., (cols - 1) as f32) as u16,
            )
        };
        // egui can lose the widget's drag/hover flags on PointerGone while
        // the button is still down. Capture the press in its original pane
        // and retain the last position for wheel events without coordinates.
        let (down, released) = ui.input(|i| {
            let pointer = &i.pointer;
            let down = pointer.primary_down();
            let released = !down && pointer.primary_released();
            if !enabled || !i.focused || !(down || released) {
                tab.selection_pointer = None;
            } else if pointer.primary_pressed() {
                tab.selection_pointer = pointer
                    .press_origin()
                    .filter(|_| r.is_pointer_button_down_on());
                if let Some(pos) = tab.selection_pointer {
                    let point = tab.point(cell(pos));
                    if i.modifiers.shift && tab.anchor.is_some() {
                        tab.end = Some(point);
                    } else {
                        tab.anchor = Some(point);
                        tab.end = None;
                    }
                }
            }
            if let Some(pos) = &mut tab.selection_pointer {
                *pos = pointer.interact_pos().unwrap_or(*pos);
            }
            (down, released)
        });
        let held = tab.selection_pointer.is_some();
        let mut copy = false;
        let mut analyze = false;
        r.context_menu(|ui| {
            if ui.button("复制选区").clicked() {
                copy = true;
                ui.close()
            }
            if ui.button("粘贴").clicked() {
                ui.ctx().send_viewport_cmd(e::ViewportCommand::RequestPaste);
                ui.close()
            }
            if ui.button("全选").clicked() {
                tab.select_all();
                ui.close()
            }
            if ui
                .add_enabled(
                    tab.anchor.is_some() && tab.end.is_some() && !self.assistant.busy(&id),
                    Button::new(format!("{}  用 AI 分析选区", ic::SPARKLE)),
                )
                .on_disabled_hover_text("请先选中终端文字，或等待当前回答完成")
                .clicked()
            {
                analyze = true;
                ui.close();
            }
            if ui.checkbox(&mut auto_copy, "选中即复制").changed() {
                self.io
                    .send(json!({"op":"saveSettings","input":{"terminalCopyOnSelect":auto_copy}}));
            }
            ui.separator();
            if ui.button("回到底部").clicked() {
                tab.parser.screen_mut().set_scrollback(0);
                ui.close()
            }
        });
        let mut scrolled = false;
        if enabled && (held || !down && !released && r.hovered()) {
            ui.ctx().set_cursor_icon(e::CursorIcon::Text);
            let (dy, ctrl, time, pos) = ui.input(|i| {
                (
                    i.raw_scroll_delta.y,
                    i.modifiers.ctrl || i.modifiers.command,
                    i.time,
                    tab.selection_pointer
                        .or(i.pointer.hover_pos())
                        .unwrap_or_default(),
                )
            });
            if dy != 0. {
                let s = tab.parser.screen_mut();
                if ctrl {
                    if time - self.zoom_time > 0.09 {
                        zoom = dy.signum() as i16;
                        self.zoom_time = time;
                    }
                } else if s.mouse_protocol_mode() != MouseProtocolMode::None
                    && (!held || s.alternate_screen())
                {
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
        // Wheel reports are local to one pane, even with broadcast input enabled.
        if !input.is_empty() {
            if tab.status == "已连接" {
                self.io
                    .send(json!({"op":"input","tab":tab.id,"data":input}));
            }
            input.clear();
        }
        if let Some(pos) = tab.selection_pointer {
            if scrolled || tab.end.is_some() || ui.input(|i| i.pointer.is_decidedly_dragging()) {
                tab.end = Some(tab.point(cell(pos)));
            }
            if released {
                tab.selection_pointer = None;
            }
        }
        // A stationary wheel gesture can still be classified as a click.
        // Do not replace its multi-row selection on a rapid second press.
        if enabled && (!held || tab.end.is_none()) && (r.triple_clicked() || r.double_clicked()) {
            if let Some(pos) = r.interact_pointer_pos().filter(|pos| inner.contains(*pos)) {
                tab.select_at(tab.point(cell(pos)), r.triple_clicked());
            }
        } else if r.clicked()
            && (tab.end.is_none()
                || (ui.input(|i| i.pointer.primary_pressed() && !i.modifiers.shift)))
        {
            tab.clear_selection();
        }
        if enabled && auto_copy && tab.end.is_some() && (held && released || r.clicked()) {
            copy = true;
        }
        if enabled
            && !self.web
            && !self.broadcast
            && tab.session.is_empty()
            && tab.status == "已连接"
            && r.hovered()
        {
            let paths = ui.input(|i| {
                i.raw
                    .dropped_files
                    .iter()
                    .filter_map(|file| path_argument(file.path.as_ref()?.to_str()?))
                    .collect::<Vec<_>>()
            });
            if !paths.is_empty() {
                tab.parser.screen_mut().set_scrollback(0);
                self.io
                    .send(json!({"op":"input","tab":tab.id,"data":paths.join(" ")}));
            }
        }
        let s = tab.parser.screen();
        let accepts_keys = enabled
            && active
            && !ui.ctx().wants_keyboard_input()
            && !e::Popup::is_any_open(ui.ctx());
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
                f = contrast(f, b);
                let pos = inner.min + vec2(w * col as f32, h * row as f32);
                let rect = Rect::from_min_size(pos, vec2(if c.is_wide() { 2. * w } else { w }, h));
                if b != bg {
                    p.rect_filled(rect, 0., b);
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
        if cursor {
            let width = (1.5 * dpi).round().max(1.) / dpi;
            let col =
                cx.saturating_sub(s.cell(cy, cx).is_some_and(|c| c.is_wide_continuation()) as u16);
            let pos = inner.min + vec2((col as f32 * w * dpi).round() / dpi, cy as f32 * h);
            p.rect_filled(
                Rect::from_min_size(pos, vec2(width, h)),
                0.,
                if filled { fg } else { Color::from_gray(155) },
            );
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
        if analyze {
            let selected = tab.selected();
            self.assistant.selected(&id, selected);
            self.select(id);
            self.focus = false;
            self.ai = true;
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
    pub(super) fn fixture() -> (App, Context) {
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
    pub(super) fn button(x: f32, y: f32, pressed: bool) -> Event {
        Event::PointerButton {
            pos: e::pos2(x, y),
            button: e::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        }
    }
    fn click_cell(app: &mut App, ctx: &Context, column: u16) {
        let width = ctx
            .fonts(|f| f.glyph_width(&FontId::monospace(app.font as f32), 'M'))
            .round_to_pixels(ctx.pixels_per_point());
        let x = 18. + (column as f32 + 0.5) * width;
        frame(app, ctx, vec![button(x, 66., true)]);
        frame(app, ctx, vec![button(x, 66., false)]);
    }
    #[test]
    fn mac_word_line_and_interrupt_keys() {
        let cmd = e::Modifiers {
            mac_cmd: true,
            command: true,
            ..Default::default()
        };
        let key = |key, modifiers| Event::Key {
            key,
            pressed: true,
            repeat: false,
            physical_key: None,
            modifiers,
        };
        let events = [
            key(Key::ArrowLeft, cmd),
            key(Key::ArrowRight, cmd),
            key(Key::ArrowLeft, e::Modifiers::ALT),
            key(Key::ArrowRight, e::Modifiers::ALT),
            key(Key::Backspace, e::Modifiers::ALT),
            key(Key::Backspace, cmd),
            key(Key::C, cmd),
            key(Key::C, e::Modifiers::CTRL),
        ];
        assert_eq!(
            keys(&events, false, false),
            "\x01\x05\x1bb\x1bf\x1b\x7f\x15\x03"
        );
    }

    #[test]
    fn select_all_and_switch_tab_are_terminal_local() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        app.tabs[1].output(&b"line\r\n".repeat(50));
        let cmd = |key, shift| Event::Key {
            key,
            pressed: true,
            repeat: false,
            physical_key: None,
            modifiers: e::Modifiers {
                mac_cmd: true,
                command: true,
                shift,
                ..Default::default()
            },
        };
        frame(&mut app, &ctx, vec![cmd(Key::A, false)]);
        assert_eq!(app.tabs[1].selected().lines().count(), 50);
        frame(&mut app, &ctx, vec![cmd(Key::CloseBracket, true)]);
        assert_eq!(app.active, "c");
        frame(&mut app, &ctx, vec![cmd(Key::OpenBracket, true)]);
        assert_eq!(app.active, "b");
    }

    #[test]
    fn copy_on_selection_is_opt_in() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        app.tabs[1].output(b"copy-me");
        for enabled in [false, true] {
            app.data["state"]["settings"]["terminalCopyOnSelect"] = enabled.into();
            frame(&mut app, &ctx, vec![button(19., 66., true)]);
            frame(&mut app, &ctx, vec![Event::PointerMoved(e::pos2(98., 66.))]);
            let out = frame(&mut app, &ctx, vec![button(98., 66., false)]);
            assert_eq!(
                out.platform_output
                    .commands
                    .iter()
                    .any(|cmd| matches!(cmd,e::OutputCommand::CopyText(value) if value=="copy-me")),
                enabled
            );
        }
    }

    #[test]
    fn double_click_selects_path_triple_click_selects_logical_line() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        let path = format!("/var/log/{}中文-01.log", "project/".repeat(12));
        let line = format!("ls '{path}' && pwd");
        app.tabs[1].output(line.as_bytes());
        click_cell(&mut app, &ctx, 10);
        assert!(app.tabs[1].selected().is_empty());
        click_cell(&mut app, &ctx, 10);
        assert_eq!(app.tabs[1].selected(), path);
        click_cell(&mut app, &ctx, 10);
        assert_eq!(app.tabs[1].selected(), line);
    }

    #[test]
    fn double_click_in_late_ls_column_matches_drawn_glyphs() {
        for dpi in [1., 1.25, 1.5, 2.] {
            for size in 10..=28 {
                let (mut app, ctx) = fixture();
                app.font = size;
                let render = |app: &mut App, events| {
                    let mut raw = e::RawInput {
                        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1600., 280.))),
                        events,
                        ..Default::default()
                    };
                    raw.viewports
                        .get_mut(&e::ViewportId::ROOT)
                        .unwrap()
                        .native_pixels_per_point = Some(dpi);
                    ctx.run(raw, |ctx| {
                        app.tabs_bar(ctx);
                        e::CentralPanel::default().show(ctx, |ui| app.terminal(ui, true));
                    })
                };
                render(&mut app, vec![]);
                app.tabs[1]
                    .output("项目\t\t\tDesktop\t\t\tGolandProjects\t\tModelWhale".as_bytes());
                let output = render(&mut app, vec![]);
                // Measure what egui actually draws, independently of the hit-test math.
                let (left, right, step) = output
                    .shapes
                    .iter()
                    .find_map(|s| {
                        let e::Shape::Text(text) = &s.shape else {
                            return None;
                        };
                        let start = text.galley.text().find("GolandProjects")?;
                        let glyphs = &text.galley.rows[0].glyphs;
                        let x = |i: usize| text.pos.x + glyphs[start + i].pos.x;
                        Some((x(0), x(14), x(1) - x(0)))
                    })
                    .expect("ls column");
                let click = |app: &mut App| {
                    let x = left + 0.5 * step;
                    render(app, vec![button(x, 66., true)]);
                    render(app, vec![button(x, 66., false)])
                };
                click(&mut app);
                let out = click(&mut app);
                let bounds = out
                    .shapes
                    .iter()
                    .filter_map(|s| match &s.shape {
                        e::Shape::Rect(rect) if rect.fill == SELECTION_BG => Some(rect.rect),
                        _ => None,
                    })
                    .fold(Rect::NOTHING, Rect::union);
                assert_eq!(
                    app.tabs[1].selected(),
                    "GolandProjects",
                    "{dpi}x {size}px, glyphs {left}..{right}, selection {bounds:?}"
                );
                assert!(
                    (bounds.left() - left).abs() < 0.51 / dpi
                        && (bounds.right() - right).abs() < 0.51 / dpi,
                    "{dpi}x {size}px, glyphs {left}..{right}, selection {bounds:?}"
                );
            }
        }
    }

    #[test]
    fn double_click_on_wide_continuation_in_history() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        let tab = &mut app.tabs[1];
        tab.output("ls 中文目录 file\r\n".as_bytes());
        tab.output(&b"other\r\n".repeat(35));
        tab.parser.screen_mut().set_scrollback(usize::MAX);
        let offset = tab.parser.screen().scrollback();
        click_cell(&mut app, &ctx, 4);
        click_cell(&mut app, &ctx, 4);
        assert_eq!(app.tabs[1].selected(), "中文目录");
        assert_eq!(app.tabs[1].parser.screen().scrollback(), offset);
    }

    #[test]
    fn terminal_draws_a_thin_caret_in_front_of_wide_text() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        app.tabs[1].output("中\r".as_bytes());
        let out = frame(&mut app, &ctx, vec![]);
        let caret = out
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                e::Shape::Rect(rect) if rect.rect.top() > 50. && rect.fill == Color::WHITE => {
                    Some(rect.rect)
                }
                _ => None,
            })
            .expect("active caret");
        assert!(caret.width() <= 2. && caret.height() > 10., "{caret:?}");
    }

    #[test]
    fn paste_file_url_only_into_local_mac_shell() {
        struct Capture(std::rc::Rc<std::cell::RefCell<Vec<String>>>);
        impl Transport for Capture {
            fn send(&mut self, msg: V) {
                if msg["op"] == "input" {
                    self.0.borrow_mut().push(t(&msg["data"]).into());
                }
            }
            fn poll(&mut self) -> Option<V> {
                None
            }
            fn pick(&mut self, _: &str) {}
            fn save(&mut self, _: V) {}
        }
        let (mut app, ctx) = fixture();
        let messages = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        app.io = Box::new(Capture(messages.clone()));
        frame(&mut app, &ctx, vec![]);
        let url = "file:///tmp/%E4%B8%AD%20data/demo.html";
        frame(&mut app, &ctx, vec![Event::Paste(url.into())]);
        frame(&mut app, &ctx, vec![Event::Paste(format!("curl {url}"))]);
        app.tabs[1].session = "ssh".into();
        frame(&mut app, &ctx, vec![Event::Paste(url.into())]);
        app.tabs[1].session.clear();
        app.web = true;
        frame(&mut app, &ctx, vec![Event::Paste(url.into())]);
        assert_eq!(
            &*messages.borrow(),
            &["'/tmp/中 data/demo.html'", &format!("curl {url}"), url, url]
        );
    }

    #[test]
    fn search_panel_does_not_resize_or_discard_the_prompt() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        let tab = &mut app.tabs[1];
        tab.output(&b"log\r\n".repeat(24));
        tab.output(b"last prompt");
        let size = tab.parser.screen().size();
        app.action("搜索终端");
        frame(&mut app, &ctx, vec![]);
        let screen = app.tabs[1].parser.screen();
        assert_eq!(screen.size(), size);
        assert!(screen.contents().contains("last prompt"));
    }

    #[test]
    fn file_argument_quotes_spaces_and_quotes_but_rejects_network_urls_and_controls() {
        assert_eq!(
            file_url_argument("file:///Users/dev/Downloads/log.txt").as_deref(),
            Some("/Users/dev/Downloads/log.txt")
        );
        assert_eq!(
            file_url_argument("file://localhost/tmp/O%27Brien%20test").as_deref(),
            Some(r"'/tmp/O'\''Brien test'")
        );
        for invalid in [
            "file://server/path",
            "file:///a%0Ab",
            "file:///a%1bb",
            "file:///tmp/file?query",
            "ls file:///tmp/demo",
            "https://example.org/",
        ] {
            assert!(file_url_argument(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn find_enter_selects_next_match_and_wraps() {
        let (mut app, ctx) = fixture();
        app.action("搜索终端");
        app.term_search.query = "error".into();
        frame(&mut app, &ctx, vec![]);
        app.tabs[1].output("结果 ERROR other error\r\n".as_bytes());
        let enter = Event::Key {
            key: Key::Enter,
            pressed: true,
            repeat: false,
            physical_key: None,
            modifiers: Default::default(),
        };
        for expected in ["ERROR", "error", "ERROR"] {
            frame(&mut app, &ctx, vec![enter.clone()]);
            assert_eq!(app.tabs[1].selected(), expected);
        }
    }

    #[test]
    fn history_keeps_twenty_thousand_rows() {
        let mut tab = Tab::new("1".into(), "shell".into(), String::new());
        tab.parser.screen_mut().set_size(3, 10);
        tab.output(&b"log\r\n".repeat(20_010));
        tab.parser.screen_mut().set_scrollback(usize::MAX);
        assert_eq!(tab.parser.screen().scrollback(), 20_000);
    }

    pub(super) fn wheel(dy: f32) -> Event {
        Event::MouseWheel {
            unit: e::MouseWheelUnit::Point,
            delta: vec2(0., dy),
            modifiers: Default::default(),
        }
    }

    #[test]
    fn held_wheel_without_movement_is_not_a_double_click() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        app.tabs[1].output(&b"example\r\n".repeat(60));
        // A user can click to focus, then immediately hold and scroll in place.
        frame(&mut app, &ctx, vec![button(25., 120., true)]);
        frame(&mut app, &ctx, vec![button(25., 120., false)]);
        frame(&mut app, &ctx, vec![button(25., 120., true)]);
        frame(&mut app, &ctx, vec![wheel(1.)]);
        frame(&mut app, &ctx, vec![wheel(1.)]);
        frame(&mut app, &ctx, vec![button(25., 120., false)]);
        assert_eq!(app.tabs[1].parser.screen().scrollback(), 2);
        assert_eq!(app.tabs[1].selected().lines().count(), 3);
    }

    #[test]
    fn held_wheel_keeps_the_anchor_when_the_pointer_leaves_before_or_during_a_drag() {
        for moved in [false, true] {
            let (mut app, ctx) = fixture();
            app.data["state"]["settings"]["terminalCopyOnSelect"] = true.into();
            frame(&mut app, &ctx, vec![]);
            let lines: Vec<_> = (1..=160).map(|n| format!("line{n:03}")).collect();
            app.tabs[1].output(lines.join("\r\n").as_bytes());
            frame(&mut app, &ctx, vec![button(180., 262., true)]);
            let start = e::pos2(19., 262.);
            if moved {
                frame(&mut app, &ctx, vec![Event::PointerMoved(start)]);
            }
            frame(&mut app, &ctx, vec![Event::PointerGone]);
            frame(&mut app, &ctx, vec![wheel(800.)]);
            assert_eq!(app.tabs[1].parser.screen().scrollback(), 30);
            assert_eq!(app.tabs[1].selected().lines().count(), 31);
            frame(
                &mut app,
                &ctx,
                vec![Event::PointerMoved(start), wheel(800.)],
            );
            frame(&mut app, &ctx, vec![wheel(-1.)]);
            assert_eq!(app.tabs[1].parser.screen().scrollback(), 59);
            let result = frame(&mut app, &ctx, vec![button(start.x, start.y, false)]);
            let expected = lines[100..].join("\n");
            assert_eq!(app.tabs[1].selected(), expected);
            assert!(result
                .platform_output
                .commands
                .iter()
                .any(|cmd| matches!(cmd,e::OutputCommand::CopyText(text) if text == &expected)));
            frame(&mut app, &ctx, vec![wheel(-800.)]);
            assert_eq!(app.tabs[1].parser.screen().scrollback(), 29);
            assert_eq!(app.tabs[1].selected(), expected);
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

    fn tab_menu(app: &mut App, ctx: &Context, x: f32) -> e::FullOutput {
        frame(app, ctx, vec![]);
        let pos = e::pos2(x, 23.);
        for pressed in [true, false] {
            frame(
                app,
                ctx,
                vec![
                    Event::PointerMoved(pos),
                    Event::PointerButton {
                        pos,
                        button: e::PointerButton::Secondary,
                        pressed,
                        modifiers: Default::default(),
                    },
                ],
            );
        }
        frame(app, ctx, vec![])
    }

    fn menu_label(output: &e::FullOutput, label: &str) -> Pos2 {
        output
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                e::Shape::Text(text) if text.galley.text() == label => {
                    Some(text.pos + text.galley.size() * 0.5)
                }
                _ => None,
            })
            .unwrap_or_else(|| panic!("menu label missing: {label}"))
    }

    #[test]
    fn duplicate_session_from_inactive_tab_uses_clicked_host_and_full_row() {
        let (mut app, ctx) = fixture();
        app.data = json!({"state":{"sessions":[{"id":"host","name":"server"}]}});
        app.tabs[0].session = "host".into();
        let out = tab_menu(&mut app, &ctx, 50.);
        let label = menu_label(&out, "复制会话");
        assert!(menu_label(&out, "断开").y - label.y >= 28.);
        assert_eq!(app.active, "b");
        // Click blank space on the right, well outside the text.
        for down in [true, false] {
            frame(&mut app, &ctx, vec![button(label.x + 92., label.y, down)]);
        }
        assert_eq!(app.tabs.len(), 4);
        assert_eq!(app.tabs[app.current().unwrap()].session, "host");
        assert!(!e::Popup::is_any_open(&ctx));
    }

    #[test]
    fn single_local_menu_ignores_disabled_rows_and_can_duplicate() {
        let (mut app, ctx) = fixture();
        ctx.set_os(e::os::OperatingSystem::Mac);
        app.tabs.retain(|t| t.id == "b");
        let out = tab_menu(&mut app, &ctx, 65.);
        assert_eq!(
            menu_label(&out, "⌘W").y.round(),
            menu_label(&out, "关闭").y.round()
        );
        for label in ["属性", "关闭其他", "复制会话"] {
            let pos = menu_label(&out, label);
            assert!(e::Popup::is_any_open(&ctx));
            for down in [true, false] {
                frame(&mut app, &ctx, vec![button(pos.x, pos.y, down)]);
            }
        }
        assert_eq!(app.tabs.len(), 2);
        assert_eq!(app.tabs[0].id, "b");
        assert_eq!(app.current(), Some(1));
        assert!(app.tabs[1].session.is_empty());
        assert!(app.dialog.is_empty());
    }

    #[test]
    fn close_others_keeps_the_right_clicked_tab() {
        let (mut app, ctx) = fixture();
        let out = tab_menu(&mut app, &ctx, 380.);
        let pos = menu_label(&out, "关闭其他");
        for down in [true, false] {
            frame(&mut app, &ctx, vec![button(pos.x, pos.y, down)]);
        }
        assert_eq!(app.tabs.len(), 1);
        assert_eq!(app.active, "c");
    }

    #[test]
    fn can_replace_local_tab_in_first_position_with_wider_ssh_tab() {
        let (mut app, ctx) = fixture();
        app.tabs[0].name = "master-预发布环境-ARM64-03".into();
        app.tabs[0].session = "host".into();
        app.tabs[2].name = "本地终端 3".into();
        let drag = |app: &mut App, start, end| {
            frame(app, &ctx, vec![]);
            frame(app, &ctx, vec![button(start, 23., true)]);
            frame(app, &ctx, vec![Event::PointerMoved(e::pos2(end, 23.))]);
            frame(app, &ctx, vec![button(end, 23., false)]);
            frame(app, &ctx, vec![]);
            app.tabs.iter().map(|t| t.id.as_str()).collect::<String>()
        };
        assert_eq!(drag(&mut app, 433., 30.), "cab");
        assert_eq!(drag(&mut app, 195., 80.), "acb");
        assert_eq!(drag(&mut app, 420., 100.), "bac");
        assert_eq!(app.active, "b");
    }

    #[test]
    fn tab_drop_uses_pointer_even_when_grabbed_on_the_left() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        frame(&mut app, &ctx, vec![button(315., 23., true)]);
        frame(
            &mut app,
            &ctx,
            vec![Event::PointerMoved(e::pos2(205., 23.))],
        );
        frame(&mut app, &ctx, vec![button(205., 23., false)]);
        assert_eq!(app.tabs[1].id, "c");
    }

    #[test]
    fn quick_move_and_release_over_first_tab_in_one_frame() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        frame(&mut app, &ctx, vec![button(360., 23., true)]);
        frame(
            &mut app,
            &ctx,
            vec![
                Event::PointerMoved(e::pos2(74., 23.)),
                button(74., 23., false),
            ],
        );
        assert_eq!(app.tabs[0].id, "c");
        assert!(app.drag.is_none());
    }

    #[test]
    fn clicking_or_releasing_below_tabs_does_not_reorder() {
        let (mut app, ctx) = fixture();
        frame(&mut app, &ctx, vec![]);
        frame(&mut app, &ctx, vec![button(360., 23., true)]);
        frame(&mut app, &ctx, vec![button(358., 23., false)]);
        assert_eq!(app.active, "c");
        assert!(app.drag.is_none());
        frame(&mut app, &ctx, vec![button(360., 23., true)]);
        frame(&mut app, &ctx, vec![Event::PointerMoved(e::pos2(40., 23.))]);
        frame(&mut app, &ctx, vec![button(40., 95., false)]);
        assert_eq!(app.tabs[2].id, "c");
        assert!(app.drag.is_none());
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

#[cfg(test)]
mod docking_tests;
