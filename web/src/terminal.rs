use super::*;
use e::Sense;
use e::{Event, FontId, Key, Pos2, Rect};
use vt100::{MouseProtocolEncoding, MouseProtocolMode, Parser};
pub(super) struct Tab {
    pub id: String,
    pub name: String,
    pub session: String,
    pub parser: Parser,
    pub status: &'static str,
    pub modem: bool,
    pub cancelled: bool,
    anchor: Option<(u16, u16)>,
    end: Option<(u16, u16)>,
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
        self.parser.process(bytes);
        self.log.extend(bytes);
        self.log
            .drain(..self.log.len().saturating_sub(4 * 1024 * 1024));
    }
    pub fn selected(&self) -> String {
        let (Some(a), Some(b)) = (self.anchor, self.end) else {
            return String::new();
        };
        let (a, b) = (a.min(b), a.max(b));
        self.parser
            .screen()
            .contents_between(a.0, a.1, b.0, b.1 + 1)
    }
}
fn ansi(c: vt100::Color, def: Color) -> Color {
    use vt100::Color::*;
    match c {
        Default => def,
        Rgb(r, g, b) => Color::from_rgb(r, g, b),
        Idx(n) if n < 16 => {
            let v = [
                0x283548, 0xf26c75, 0x46be95, 0xe6ad51, 0x519bff, 0xc38ae7, 0x3ac6ce, 0xd7dfed,
                0x8393ac, 0xff8c87, 0x68d9a1, 0xffd580, 0x85b9ff, 0xe3a9fa, 0x7ee6e7, 0xffffff,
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
    if (lum(f) - lum(b)).abs() > 77 {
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
                    Tab if m.shift => "\x1b[Z",
                    Tab => "\t",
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
                        .max_width((area.width() - 88.).max(100.))
                        .scroll_bar_visibility(e::scroll_area::ScrollBarVisibility::AlwaysHidden)
                        .id_salt("tabrail")
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                let mut action = None;
                                let count = self.tabs.len();
                                for i in 0..count.max(1) {
                                    let tab = self.tabs.get(i);
                                    let selected = tab.is_none_or(|t| t.id == self.active);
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
                                    let p = ui.painter_at(rect);
                                    if selected || r.hovered() {
                                        let face = rect
                                            .shrink2(vec2(1., 0.))
                                            .with_max_y(rect.bottom() - 5.);
                                        if selected {
                                            depth::button(ui, face, Style::Outline, &r);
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
                                    let Some(tab) = tab else { continue };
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
                                    if r.drag_started() {
                                        self.drag = Some(tab.id.clone())
                                    }
                                    if self.drag.is_some()
                                        && r.contains_pointer()
                                        && ui.input(|i| i.pointer.any_released())
                                    {
                                        action = Some((i, "排序"))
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
                                        "排序" => {
                                            if let Some(from) = self
                                                .tabs
                                                .iter()
                                                .position(|v| Some(&v.id) == self.drag.as_ref())
                                            {
                                                let tab = self.tabs.remove(from);
                                                self.tabs.insert(i, tab)
                                            }
                                        }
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
                                if ui.input(|i| i.pointer.any_released()) {
                                    self.drag = None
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
        let h = (size * 1.45).ceil();
        let inner = Rect::from_min_max(area.min + vec2(12., 33.), area.max - vec2(10., 8.));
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
        let bg = Color::from_rgb(40, 48, 51);
        let fg = Color::from_rgb(227, 229, 229);
        let dark = true;
        let p = ui.painter_at(area);
        p.rect_filled(area, 0., bg);
        let header = area.with_max_y(inner.top() - 2.);
        depth::gradient(
            ui,
            header,
            0,
            Color::from_rgb(53, 65, 76),
            Color::from_rgb(41, 51, 62),
        );
        p.hline(
            header.x_range(),
            header.top() + 0.5,
            Stroke::new(1., Color::from_white_alpha(25)),
        );
        p.hline(
            header.x_range(),
            header.bottom(),
            Stroke::new(1., Color::from_black_alpha(66)),
        );
        let tab = &self.tabs[index];
        let session = self.session(&tab.session);
        let title = if session.is_null() {
            tab.name.clone()
        } else {
            format!("{}@{}", t(&session["username"]), t(&session["host"]))
        };
        let top = area.min + vec2(15., 16.5);
        depth::indicator(
            &p,
            top,
            if tab.status == "已连接" {
                Color::from_rgb(89, 197, 143)
            } else {
                DIM
            },
        );
        p.text(
            top + vec2(10., 0.),
            e::Align2::LEFT_CENTER,
            title,
            FontId::monospace(11.5),
            Color::from_rgb(215, 223, 229),
        );
        p.text(
            area.right_top() + vec2(-12., 16.5),
            e::Align2::RIGHT_CENTER,
            if tab.cancelled && !tab.log.is_empty() {
                "已取消连接"
            } else if session.is_null() {
                "本地 · xterm-256color"
            } else {
                "SSH2 · xterm-256color"
            },
            FontId::monospace(11.5),
            Color::from_rgb(181, 192, 200),
        );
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
        if let Some(pos) = r.interact_pointer_pos() {
            if r.clicked() {
                tab.anchor = None;
                tab.end = None
            }
            if r.drag_started() {
                tab.anchor = Some(cell(ui.input(|i| i.pointer.press_origin().unwrap_or(pos))))
            }
            if r.dragged() {
                tab.end = Some(cell(pos))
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
        if enabled && r.hovered() {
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
                }
            }
        }
        let s = tab.parser.screen();
        if enabled && active && !ui.ctx().wants_keyboard_input() {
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
            ui.ctx().copy_text(tab.selected())
        }
        let selection = tab.anchor.zip(tab.end).map(|(a, b)| (a.min(b), a.max(b)));
        for row in 0..rows {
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
                let mut f = ansi(c.fgcolor(), fg);
                let mut b = ansi(c.bgcolor(), bg);
                if c.inverse() {
                    std::mem::swap(&mut f, &mut b)
                }
                if selection.is_some_and(|(a, b)| a <= (row, col) && (row, col) <= b) {
                    b = if dark {
                        Color::from_rgb(49, 81, 133)
                    } else {
                        Color::from_rgb(190, 218, 255)
                    }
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
        if active && !s.hide_cursor() && s.scrollback() == 0 && tab.status == "已连接" {
            let (y, x) = s.cursor_position();
            p.rect_filled(
                Rect::from_min_size(inner.min + vec2(x as f32 * w, y as f32 * h), vec2(w, h)),
                0.,
                Color::from_rgb(47, 231, 27).gamma_multiply(0.84),
            );
        }
        if s.scrollback() > 0 {
            let rect = Rect::from_min_size(inner.right_bottom() - vec2(100., 32.), vec2(96., 28.));
            if ui.put(rect, Button::new("↓ 回到底部")).clicked() {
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
