use super::*;
use e::{Align2, FontId, Pos2, Rect, Sense};
pub(super) fn chrome(dark: bool) -> Color {
    if dark {
        Color::from_rgb(38, 42, 49)
    } else {
        BG
    }
}
pub(super) fn muted(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(181, 192, 205)
    } else {
        DIM
    }
}
pub(super) fn tint(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(130, 173, 255)
    } else {
        BLUE
    }
}
pub(super) fn edge(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(66, 74, 86)
    } else {
        EDGE
    }
}
pub(super) fn soft(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(53, 60, 70)
    } else {
        Color::from_rgb(229, 232, 238)
    }
}
fn surface(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(45, 50, 58)
    } else {
        Color::from_rgb(241, 243, 246)
    }
}
pub(super) fn title_family() -> e::FontFamily {
    e::FontFamily::Name("Winshaw".into())
}
pub(super) fn title_text(ui: &Ui, rect: Rect, label: &str, size: f32, color: Color) {
    single_line(ui, rect, label, size, color, true)
}
pub(super) fn single_line(ui: &Ui, rect: Rect, label: &str, size: f32, color: Color, bold: bool) {
    if !rect.is_positive() || !ui.is_rect_visible(rect) {
        return;
    }
    let p = ui.painter_at(rect);
    let mut job = e::text::LayoutJob::simple_singleline(
        label.into(),
        FontId::new(size, title_family()),
        color,
    );
    job.wrap.max_width = (rect.width() - 1.).max(0.);
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let line = p.layout_job(job);
    let at = rect.left_center() - vec2(0., line.size().y * 0.5);
    // egui's strong text changes the color, not the font weight. Add a single
    // physical pixel to the same glyph run, with less coverage on 1x displays.
    if bold {
        let dpi = ui.ctx().pixels_per_point();
        let opacity = (0.43 * dpi).min(1.);
        p.add(
            e::epaint::TextShape::new(at + vec2(1. / dpi, 0.), line.clone(), color)
                .with_opacity_factor(opacity),
        );
    }
    p.galley(at, line, color);
}
pub(super) fn xy(origin: Pos2, x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect::from_min_size(origin + vec2(x, y), vec2(w, h))
}
pub(super) fn text(ui: &Ui, pos: Pos2, anchor: Align2, label: &str, size: f32, color: Color) {
    ui.painter()
        .text(pos, anchor, label, FontId::proportional(size), color);
}
fn wordmark(ui: &Ui, pos: Pos2, size: f32, color: Color) {
    let font = FontId::new(size, title_family());
    ui.painter()
        .text(pos, Align2::LEFT_CENTER, "winshaw", font.clone(), color);
    ui.painter().text(
        pos + vec2(0.85, 0.),
        Align2::LEFT_CENTER,
        "winshaw",
        font,
        color.gamma_multiply(if size > 15. { 0.96 } else { 0.53 }),
    );
}
fn mark(ui: &Ui, tile: Rect) {
    let radius = (tile.height() * 0.26).round() as u8;
    ui.painter()
        .add(depth::shadow(ui.visuals().dark_mode, 2, 5, 52).as_shape(tile, radius));
    depth::gradient(
        ui,
        tile,
        radius,
        Color::from_rgb(33, 68, 85),
        Color::from_rgb(10, 26, 43),
    );
    depth::rim(ui, tile, radius, Color::from_rgb(34, 67, 80));
    let fg = Color::from_rgb(116, 244, 218);
    let size = tile.width() * 0.84;
    let pos = tile.center() - vec2(size, size) * 0.5;
    let scale = size / 32.;
    let line = |coords: &[(f32, f32)], weight: f32, color: Color| {
        let points = coords
            .iter()
            .map(|&(x, y)| pos + vec2(x * scale, y * scale))
            .collect();
        ui.painter().add(e::Shape::line(
            points,
            Stroke::new((weight * scale).max(1.), color),
        ));
    };
    line(&[(5., 6.5), (11., 12.), (5., 17.5)], 2.2, fg);
    line(&[(14., 17.5), (20., 17.5)], 2.2, fg);
    let c = fg.gamma_multiply(0.7);
    for points in [
        &[(19., 6.), (27., 6.)][..],
        &[(24., 3.), (27., 6.), (24., 9.)],
        &[(27., 25.), (11., 25.)],
        &[(14., 22.), (11., 25.), (14., 28.)],
    ] {
        line(points, 1.8, c)
    }
}
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Style {
    Plain,
    Tool,
    On,
    Outline,
    Primary,
    Danger,
    Disabled,
    Muted,
    Link,
}
pub(super) fn control(
    ui: &mut Ui,
    r: Rect,
    caption: &str,
    tip: &str,
    style: Style,
    size: f32,
) -> e::Response {
    let disabled = matches!(style, Style::Disabled | Style::Muted);
    let response = ui.interact(
        r,
        ui.next_auto_id(),
        if disabled {
            Sense::hover()
        } else {
            Sense::click()
        },
    );
    ui.skip_ahead_auto_ids(1);
    response.widget_info(|| {
        e::WidgetInfo::labeled(
            e::WidgetType::Button,
            !disabled,
            if tip.is_empty() { caption } else { tip },
        )
    });
    let hovered = response.hovered() && !disabled;
    let accent = style == Style::On || style == Style::Link;
    let color = if accent {
        tint(ui)
    } else if style == Style::Tool || disabled {
        muted(ui)
    } else {
        ui.visuals().text_color()
    };
    let strong = matches!(style, Style::Primary | Style::Danger);
    let color = if disabled {
        color.gamma_multiply(0.47)
    } else if strong {
        Color::WHITE
    } else {
        color
    };
    let pressed = response.is_pointer_button_down_on() && !disabled;
    match style {
        Style::Outline | Style::On | Style::Primary | Style::Danger => {
            depth::button(ui, r, style, &response)
        }
        Style::Disabled => {
            ui.painter().rect(
                r,
                7.,
                surface(ui).gamma_multiply(0.5),
                Stroke::new(1., soft(ui)),
                e::StrokeKind::Inside,
            );
        }
        _ if pressed => depth::well(ui, r, soft(ui), edge(ui)),
        _ if hovered => {
            ui.painter().rect_filled(r, 6., soft(ui));
        }
        _ => {}
    }
    text(
        ui,
        r.center() + vec2(0., if pressed { 1. } else { 0. }),
        Align2::CENTER_CENTER,
        caption,
        size,
        color,
    );
    if response.has_focus() && !disabled {
        ui.painter().rect_stroke(
            r.expand(1.5),
            8.,
            Stroke::new(2., tint(ui).gamma_multiply(0.65)),
            e::StrokeKind::Outside,
        );
    }
    let response = if disabled {
        response
    } else {
        response.on_hover_cursor(e::CursorIcon::PointingHand)
    };
    if tip.is_empty() {
        response
    } else {
        response.on_hover_text(tip)
    }
}
pub(super) fn rule(ui: &Ui, y: f32, x: f32, w: f32) {
    ui.painter().hline(x..=x + w, y, Stroke::new(1., soft(ui)));
}
pub(super) fn bar(ui: &mut Ui, h: f32) -> Rect {
    ui.spacing_mut().item_spacing = vec2(0., 0.);
    ui.allocate_exact_size(vec2(ui.available_width(), h), Sense::hover())
        .0
}
const MENU: [(&str, &[(&str, &str)]); 7] = [
    (
        "文件",
        &[
            ("新建会话", "⌘N"),
            ("新建本地终端", "⌘T"),
            ("导入会话", ""),
            ("导出会话", ""),
            ("关闭当前标签", "⌘W"),
        ],
    ),
    (
        "编辑",
        &[("编辑当前会话", ""), ("搜索会话", "⌘K"), ("搜索终端", "⌘F")],
    ),
    (
        "查看",
        &[
            ("终端", "⌘1"),
            ("文件管理", "⌘2"),
            ("会话管理器", ""),
            ("切换主题", ""),
            ("增大终端字号", "⌘+"),
            ("减小终端字号", "⌘−"),
            ("最大化 / 还原", ""),
        ],
    ),
    (
        "工具",
        &[
            ("终端设置…", "⌘,"),
            ("SSH Key 管理", ""),
            ("AI 助手", "⌘I"),
            ("双终端分屏", ""),
            ("广播输入", ""),
            ("命令片段", ""),
            ("主机指纹", ""),
            ("导出日志", ""),
        ],
    ),
    (
        "标签",
        &[
            ("新建本地终端", "⌘T"),
            ("添加连接", ""),
            ("复制会话", ""),
            ("断开", ""),
            ("重新连接", ""),
            ("关闭当前标签", "⌘W"),
        ],
    ),
    (
        "窗口",
        &[
            ("会话管理器", ""),
            ("结束分屏", ""),
            ("组合输入", ""),
            ("传输队列", ""),
        ],
    ),
    ("帮助", &[("关于 winshaw 与快捷键", "")]),
];
impl App {
    pub(super) fn login_screen(&mut self, ctx: &Context) {
        use Style::*;
        e::CentralPanel::default()
            .frame(Frame::new().fill(chrome(ctx.style().visuals.dark_mode)))
            .show(ctx, |ui| {
                let area = ui.available_rect_before_wrap();
                let w = (area.width() - 40.).clamp(280., 390.);
                let card = Rect::from_center_size(
                    area.center(),
                    vec2(w, if self.login { 220. } else { 100. }),
                );
                let ink = ui.visuals().text_color();
                let dim = muted(ui);
                depth::bar_surface(ui, area, false);
                depth::card(ui, card, 14);
                let o = card.min + vec2(24., 24.);
                let tile = xy(o, 0., 3., 36., 36.);
                depth::tile(ui, tile, tint(ui));
                text(
                    ui,
                    tile.center(),
                    Align2::CENTER_CENTER,
                    ic::LOCK_KEY,
                    21.,
                    tint(ui),
                );
                wordmark(ui, o + vec2(48., 10.), 18., ink);
                let note = if self.login {
                    "请输入访问密码以打开 SSH 与 SFTP 工作区"
                } else {
                    &self.status
                };
                text(
                    ui,
                    o + vec2(48., 33.),
                    Align2::LEFT_CENTER,
                    note,
                    if w < 345. { 10. } else { 12. },
                    dim,
                );
                if !self.login {
                    return;
                }
                text(
                    ui,
                    o + vec2(0., 72.),
                    Align2::LEFT_CENTER,
                    "访问密码",
                    13.,
                    ink,
                );
                let field = ui.place(
                    xy(o, 0., 86., w - 48., 35.),
                    TextEdit::singleline(&mut self.password)
                        .password(true)
                        .hint_text("输入 WINSHAW_PASSWORD")
                        .margin(vec2(10., 4.))
                        .min_size(vec2(0., 35.))
                        .vertical_align(Align::Center)
                        .desired_width(f32::INFINITY),
                );
                if std::mem::take(&mut self.focus_login) {
                    field.request_focus()
                }
                let enabled = !self.password.is_empty() && !self.saving;
                let button = control(
                    ui,
                    xy(o, w - 148., 137., 100., 35.),
                    if self.saving {
                        "登录中…"
                    } else {
                        "进入工作区"
                    },
                    "",
                    if enabled { Primary } else { Disabled },
                    13.5,
                );
                ui.painter_at(xy(o, 0., 130., w - 160., 48.)).text(
                    o + vec2(0., 154.),
                    Align2::LEFT_CENTER,
                    &self.alert,
                    FontId::proportional(12.),
                    Color::from_rgb(205, 55, 61),
                );
                if enabled
                    && (button.clicked()
                        || (field.lost_focus() && ctx.input(|i| i.key_pressed(e::Key::Enter))))
                {
                    self.saving = true;
                    self.send(json!({"op":"login","password":self.password}));
                    self.password.clear();
                    self.alert.clear();
                }
            });
    }
    pub(super) fn action(&mut self, name: &str) {
        match name{
            "新建会话"|"添加连接"=>self.create(""),
            "新建本地终端"=>self.connect(&V::Null,None),
            "导入会话"=>self.open(name,json!({"format":"json"})),
            "导出会话"|"主机指纹"|"关于 winshaw 与快捷键"|"新建分组"=>self.open(name,json!({})),
            "编辑当前会话"=>if let Some(i)=self.current(){let s=self.session(&self.tabs[i].session);if !s.is_null(){self.open("编辑会话",s)}},
            "复制会话"=>if let Some(i)=self.current(){let s=self.session(&self.tabs[i].session);self.connect(&s,Some(self.active.clone()))},
            "断开"=>if self.current().is_some(){self.send(json!({"op":"disconnect","tab":self.active}))},
            "重新连接"=>self.reconnect(),
            "关闭当前标签"=>self.close(&self.active.clone()),
            "搜索会话"=>{self.sidebar=true;self.focus=false;self.search_focus=true}
            "搜索终端"=>{self.find = !self.find;self.term_search.focus=self.find;self.file_view=false}
            "会话管理器"=>{self.sidebar = !self.sidebar||self.focus;self.focus=false}
            "终端"=>self.file_view=false,
            "文件管理"=>{self.file_view=true;self.focus=false;self.refresh_all()}
            "切换主题"=>self.send(json!({"op":"saveSettings","input":{"theme":if self.state()["settings"]["theme"]=="dark"{"light"}else{"dark"}}})),
            "终端设置…"=>self.open("偏好设置",self.state()["settings"].clone()),
            "增大终端字号"=>self.zoom(1),"减小终端字号"=>self.zoom(-1),
            "最大化 / 还原"=>{self.focus = !self.focus;self.file_view=false}
            "SSH Key 管理"=>self.open("SSH 密钥",json!({})),
            "AI 助手"=>self.toggle_assistant(),
            "双终端分屏"=>if self.split.is_some(){self.split=None}else if let Some(other)=self.tabs.iter().find(|x|x.id!=self.active){self.split=Some(other.id.clone())},
            "结束分屏"=>self.split=None,
            "广播输入"=>self.broadcast = !self.broadcast,
            "组合输入"=>{self.file_view=false;self.multiline = !self.multiline}
            "命令片段"=>self.open("快捷命令",json!({"items":self.state()["snippets"]})),
            "传输队列"=>self.show_jobs = !self.show_jobs,
            "导出日志"=>if let Some(i)=self.current(){self.io.save(download("winshaw.log",self.tabs[i].log.make_contiguous()))},
            _=>{}
        }
    }
    fn address_open(&mut self) {
        let addr = self.address.trim().to_owned();
        if addr.is_empty() {
            return;
        }
        if let Some(s) = list(&self.state()["sessions"])
            .iter()
            .find(|s| s["name"] == addr || s["host"] == addr)
            .cloned()
        {
            self.connect(&s, None)
        } else {
            let value = addr.strip_prefix("ssh://").unwrap_or(&addr);
            let (user, host) = value.rsplit_once('@').unwrap_or(("root", value));
            let (host, port) = host
                .rsplit_once(':')
                .filter(|(a, b)| (!a.contains(':') || a.ends_with(']')) && b.parse::<u16>().is_ok())
                .map(|(a, b)| (a, b.parse::<u16>().unwrap()))
                .unwrap_or((host, 22));
            self.create("");
            self.form["host"] = host.trim_matches(['[', ']']).into();
            self.form["name"] = host.into();
            self.form["username"] = user.into();
            self.form["port"] = port.into();
        }
        self.address.clear()
    }
    pub(super) fn title(&self) -> String {
        if let Some(i) = self.current() {
            let tab = &self.tabs[i];
            let s = self.session(&tab.session);
            if !s.is_null() {
                return format!("{}@{}", t(&s["username"]), t(&s["host"]));
            }
            return tab.name.clone();
        }
        "SSH 终端与 SFTP".into()
    }
    pub(super) fn top(&mut self, ctx: &Context) {
        use Style::*;
        let dark = ctx.style().visuals.dark_mode;
        e::TopBottomPanel::top("title")
            .exact_height(52.)
            .frame(Frame::new().fill(chrome(dark)))
            .show(ctx, |ui| {
                let r = bar(ui, 52.);
                depth::bar_surface(ui, r, false);
                let o = r.min;
                let w = r.width();
                let start = if self.web { 18. } else { 86. };
                let title = if let Some(i) = self.current() {
                    let s = self.session(&self.tabs[i].session);
                    if s.is_null() {
                        self.tabs[i].name.clone()
                    } else {
                        format!("{} — {}", self.tabs[i].name, t(&s["host"]))
                    }
                } else {
                    self.title()
                };
                let width = (w * 0.31).clamp(210., 400.);
                let x =
                    ((w - width) * 0.5 + if self.web { 10. } else { 46. }).min(w - width - 197.);
                let brand = xy(o, 0., 0., x - 12., 52.);
                if !self.web
                    && ui
                        .interact(brand, "drag-bar".into(), Sense::drag())
                        .drag_started()
                {
                    ctx.send_viewport_cmd(e::ViewportCommand::StartDrag)
                }
                mark(ui, xy(o, start - 3., 13., 26., 26.));
                wordmark(
                    ui,
                    o + vec2(start + 31., 26.),
                    13.5,
                    ui.visuals().text_color(),
                );
                single_line(
                    ui,
                    brand.with_min_x(o.x + start + 104.),
                    &title,
                    11.7,
                    muted(ui),
                    false,
                );
                let box_rect = xy(o, x, 10., width, 32.);
                depth::well(ui, box_rect, ui.visuals().extreme_bg_color, edge(ui));
                text(
                    ui,
                    box_rect.left_center() + vec2(17., 0.),
                    Align2::CENTER_CENTER,
                    ic::LOCK_KEY,
                    15.,
                    muted(ui),
                );
                let edit = ui.place(
                    xy(o, x + 31., 14., width - 66., 24.),
                    TextEdit::singleline(&mut self.address)
                        .frame(false)
                        .margin(vec2(0., 4.))
                        .hint_text(R::new("主机、IP 地址或会话名称").color(muted(ui))),
                );
                let submit = control(
                    ui,
                    xy(o, x + width - 31., 13., 27., 26.),
                    ic::ARROW_RIGHT,
                    "连接或预填会话",
                    if self.address.trim().is_empty() {
                        Muted
                    } else {
                        Tool
                    },
                    15.,
                )
                .clicked();
                if submit || edit.lost_focus() && ui.input(|i| i.key_pressed(e::Key::Enter)) {
                    self.address_open()
                }
                if control(
                    ui,
                    xy(o, w - 173., 11., 30., 30.),
                    ic::SQUARES_FOUR,
                    "会话管理器",
                    if self.sidebar && !self.focus {
                        On
                    } else {
                        Tool
                    },
                    16.,
                )
                .clicked()
                {
                    self.action("会话管理器")
                }
                if control(
                    ui,
                    xy(o, w - 138., 11., 30., 30.),
                    if dark { ic::SUN } else { ic::MOON },
                    "切换主题",
                    Tool,
                    16.,
                )
                .clicked()
                {
                    self.action("切换主题")
                }
                if control(
                    ui,
                    xy(o, w - 103., 9., 89., 34.),
                    &format!("{}  AI 助手", ic::SPARKLE),
                    "打开或关闭 AI 助手  ⌘I",
                    if self.ai && !self.focus { Primary } else { On },
                    13.5,
                )
                .clicked()
                {
                    self.action("AI 助手")
                }
            });
        e::TopBottomPanel::top("menubar")
            .exact_height(44.)
            .frame(Frame::new().fill(ctx.style().visuals.panel_fill))
            .show(ctx, |ui| {
                let r = bar(ui, 44.);
                depth::bar_surface(ui, r, false);
                let o = r.min;
                let w = r.width();
                let online = self
                    .current()
                    .is_some_and(|i| self.tabs[i].status != "已断开");
                let compact = w < 1040.;
                let mw = if compact { 37. } else { 43. };
                for (n, (title, entries)) in MENU.iter().enumerate() {
                    let rect = xy(o, 11. + n as f32 * mw, 7., mw, 30.);
                    let resp = control(ui, rect, title, "", Plain, 13.);
                    e::Popup::menu(&resp).width(230.).show(|ui| {
                        ui.spacing_mut().item_spacing = vec2(0., 1.);
                        for &(cmd, key) in *entries {
                            let enabled = match cmd {
                                "断开" => online,
                                "重新连接" => !online && !self.tabs.is_empty(),
                                "编辑当前会话" => self
                                    .current()
                                    .is_some_and(|i| !self.tabs[i].session.is_empty()),
                                "双终端分屏" | "广播输入" => self.tabs.len() >= 2,
                                "结束分屏" => self.split.is_some(),
                                "搜索终端" | "关闭当前标签" | "复制会话" | "导出日志" => {
                                    !self.tabs.is_empty()
                                }
                                _ => true,
                            };
                            let r = ui.add_enabled(
                                enabled,
                                Button::new(cmd)
                                    .frame(false)
                                    .min_size(vec2(215., 31.))
                                    .shortcut_text(key),
                            );
                            if r.clicked() {
                                self.action(cmd);
                                ui.close()
                            }
                        }
                    });
                }
                let mut x = 19. + mw * 7.;
                let sep = |ui: &Ui, x: f32| {
                    ui.painter().vline(
                        o.x + x,
                        (o.y + 13.)..=(o.y + 31.),
                        Stroke::new(1., edge(ui)),
                    );
                };
                sep(ui, x);
                x += 10.;
                for (cmd, icon, len, enabled) in [
                    ("断开", ic::PLUG, 60., online),
                    (
                        "重新连接",
                        ic::ARROWS_CLOCKWISE,
                        84.,
                        !online && !self.tabs.is_empty(),
                    ),
                ] {
                    let len = if compact { 32. } else { len };
                    let label = if compact {
                        icon.to_string()
                    } else {
                        format!("{icon}  {cmd}")
                    };
                    if control(
                        ui,
                        xy(o, x, 7., len, 30.),
                        &label,
                        cmd,
                        if enabled { Outline } else { Disabled },
                        if compact { 16. } else { 12. },
                    )
                    .clicked()
                    {
                        self.action(cmd)
                    }
                    x += len + 5.;
                }
                sep(ui, x + 2.);
                x += 10.;
                for (icon, name) in [
                    (ic::KEY, "SSH Key 管理"),
                    (ic::PLUS, "新建会话"),
                    (ic::FOLDER_OPEN, "导入会话"),
                ] {
                    if control(ui, xy(o, x, 7., 30., 30.), icon, name, Tool, 16.).clicked() {
                        self.action(name)
                    }
                    x += 30.;
                }
                sep(ui, x + 3.);
                x += 12.;
                let group = xy(o, x, 5., 130., 34.);
                depth::well(ui, group, soft(ui), edge(ui));
                for (i, icon, name, cmd) in [
                    (0, ic::TERMINAL, "终端", "终端"),
                    (1, ic::FOLDER, "文件", "文件管理"),
                ] {
                    let rect = xy(group.min, 3. + 62. * i as f32, 3., 62., 28.);
                    let active = self.file_view == (i == 1);
                    if control(
                        ui,
                        rect,
                        &format!("{icon}  {name}"),
                        "",
                        if active { On } else { Tool },
                        13.5,
                    )
                    .clicked()
                    {
                        self.action(cmd)
                    }
                }
                x += 146.;
                let mut end = w - 11.;
                for (icon, name, active, enabled) in [
                    (
                        if self.focus {
                            ic::CORNERS_IN
                        } else {
                            ic::CORNERS_OUT
                        },
                        "最大化 / 还原",
                        self.focus,
                        !self.tabs.is_empty(),
                    ),
                    (ic::PLUS, "增大终端字号", false, true),
                    ("", "字号", false, true),
                    (ic::MINUS, "减小终端字号", false, true),
                    (
                        ic::DOWNLOAD_SIMPLE,
                        "导出日志",
                        false,
                        !self.tabs.is_empty(),
                    ),
                    (
                        ic::BROADCAST,
                        "广播输入",
                        self.broadcast,
                        self.tabs.len() > 1,
                    ),
                    (
                        ic::COLUMNS,
                        "双终端分屏",
                        self.split.is_some(),
                        self.tabs.len() > 1,
                    ),
                    (
                        ic::MAGNIFYING_GLASS,
                        "搜索终端",
                        self.find,
                        !self.tabs.is_empty(),
                    ),
                ] {
                    if name == "字号" {
                        end -= 57.;
                        let rect = xy(o, end, 7., 55., 30.);

                        let resp = control(
                            ui,
                            rect,
                            &format!("{}px {}", self.font, ic::CARET_DOWN),
                            "终端字号",
                            Outline,
                            12.,
                        );
                        e::Popup::menu(&resp).show(|ui| {
                            for n in 10..=28 {
                                if ui
                                    .selectable_label(n == self.font, format!("{n} px"))
                                    .clicked()
                                {
                                    if n != self.font {
                                        self.zoom(n as i16 - self.font as i16)
                                    }
                                    ui.close()
                                }
                            }
                        });
                        continue;
                    }
                    if name == "导出日志" {
                        end -= 15.;
                        sep(ui, end + 7.)
                    }
                    end -= 32.;
                    if end < x - 12. {
                        continue;
                    }
                    if control(
                        ui,
                        xy(o, end, 7., 30., 30.),
                        icon,
                        name,
                        if !enabled {
                            Muted
                        } else if active {
                            On
                        } else {
                            Tool
                        },
                        16.,
                    )
                    .clicked()
                    {
                        self.action(name)
                    }
                }
                if !self.tabs.is_empty() && end > x + 60. {
                    sep(ui, x - 7.);
                    ui.painter().circle_filled(
                        o + vec2(x + 3., 22.),
                        3.,
                        if online { GREEN } else { muted(ui) },
                    );
                    ui.painter_at(xy(o, x + 12., 0., end - x - 14., 44.)).text(
                        o + vec2(x + 12., 22.),
                        Align2::LEFT_CENTER,
                        self.title(),
                        FontId::monospace(11.),
                        muted(ui),
                    );
                }
            });
    }
    pub(super) fn sidebar(&mut self, ctx: &Context) {
        use Style::*;
        let saved = self.state()["settings"]["sidebarWidth"]
            .as_u64()
            .unwrap_or(240);
        let panel = e::SidePanel::left("sidebar")
            .resizable(true)
            .width_range(232.0..=540.)
            .default_width(saved as f32)
            .frame(Frame::new().fill(chrome(ctx.style().visuals.dark_mode)))
            .show(ctx, |ui| {
                let area = ui.available_rect_before_wrap();
                let w = area.width();
                let dark = ui.visuals().dark_mode;
                let (top, bottom) = if dark {
                    (Color::from_rgb(42, 49, 61), Color::from_rgb(30, 36, 45))
                } else {
                    (
                        Color::from_rgb(244, 248, 253),
                        Color::from_rgb(227, 234, 245),
                    )
                };
                depth::gradient(ui, area, 0, top, bottom);
                ui.set_min_width(w);
                let o = area.min;
                let h = area.height();
                let label = ui.visuals().text_color();
                let dim = muted(ui);
                title_text(ui, xy(o, 16., 9., w - 66., 28.), "会话管理器", 14., label);
                if control(
                    ui,
                    xy(o, w - 39., 10., 26., 26.),
                    ic::X,
                    "隐藏会话管理器",
                    Tool,
                    13.,
                )
                .clicked()
                {
                    self.sidebar = false
                }
                let search = xy(o, 12., 46., w - 24., 34.);
                depth::well(ui, search, ui.visuals().extreme_bg_color, edge(ui));
                text(
                    ui,
                    search.left_center() + vec2(16., 0.),
                    Align2::CENTER_CENTER,
                    ic::MAGNIFYING_GLASS,
                    15.,
                    dim,
                );
                text(
                    ui,
                    search.right_center() - vec2(10., 0.),
                    Align2::RIGHT_CENTER,
                    "⌘ K",
                    11.,
                    dim,
                );
                let response = ui.place(
                    search.shrink2(vec2(30., 4.)),
                    TextEdit::singleline(&mut self.search)
                        .hint_text(R::new("搜索会话").color(dim))
                        .margin(vec2(0., 4.))
                        .frame(false),
                );
                if self.search_focus {
                    response.request_focus();
                    self.search_focus = false
                }
                let width = (w - 26.) / 3.;
                depth::well(ui, xy(o, 7., 86., w - 14., 37.), soft(ui), edge(ui));
                for (i, (icon, name)) in [
                    (ic::SQUARES_FOUR, "全部会话"),
                    (ic::STAR, "收藏会话"),
                    (ic::CLOCK, "最近连接"),
                ]
                .iter()
                .enumerate()
                {
                    if control(
                        ui,
                        xy(o, 10. + i as f32 * (width + 3.), 89., width, 31.),
                        &format!("{icon} {name}"),
                        "",
                        if self.filter == i { On } else { Tool },
                        11.15,
                    )
                    .clicked()
                    {
                        self.filter = i
                    }
                }
                rule(ui, o.y + 130., o.x, w);
                text(
                    ui,
                    o + vec2(16., 156.),
                    Align2::LEFT_CENTER,
                    "会话分组",
                    12.,
                    dim,
                );
                for (i, (icon, cmd)) in [
                    (ic::PLUS, "新建会话"),
                    (ic::FOLDER_OPEN, "导入会话"),
                    (ic::FOLDER_PLUS, "新建分组"),
                ]
                .iter()
                .enumerate()
                {
                    if control(
                        ui,
                        xy(o, w - 34. - 25. * i as f32, 144., 23., 23.),
                        icon,
                        cmd,
                        Tool,
                        15.,
                    )
                    .clicked()
                    {
                        self.action(cmd)
                    }
                }
                let tree = xy(o, 7., 174., w - 15., (h - 266.).max(45.));
                ui.scope_builder(e::UiBuilder::new().max_rect(tree), |ui| {
                    ui.spacing_mut().item_spacing = vec2(1., 1.);
                    ScrollArea::vertical()
                        .id_salt("tree")
                        .auto_shrink([false, false])
                        .show(ui, |ui| {
                            let mut sessions = list(&self.state()["sessions"]).to_vec();
                            if self.filter == 2 {
                                sessions
                                    .sort_by_key(|v| std::cmp::Reverse(v["lastConnected"].as_u64()))
                            }
                            let q = self.search.to_lowercase();
                            sessions.retain(|s| {
                                (self.filter != 1 || s["favorite"] == true)
                                    && (self.filter != 2 || s["lastConnected"].is_number())
                                    && ["name", "group", "host", "username", "tags"]
                                        .iter()
                                        .any(|k| s[*k].to_string().to_lowercase().contains(&q))
                            });
                            let groups = list(&self.state()["groups"]).to_vec();
                            let (row, root) = ui.allocate_exact_size(
                                vec2(ui.available_width(), 34.),
                                Sense::click(),
                            );
                            if root.hovered() {
                                ui.painter().rect_filled(row, 6., soft(ui));
                            }
                            let arrow = if self.expanded {
                                ic::CARET_DOWN
                            } else {
                                ic::CARET_RIGHT
                            };
                            text(
                                ui,
                                row.left_center() + vec2(8., 0.),
                                Align2::LEFT_CENTER,
                                arrow,
                                12.,
                                dim,
                            );
                            text(
                                ui,
                                row.left_center() + vec2(27., 0.),
                                Align2::LEFT_CENTER,
                                ic::FOLDER_OPEN,
                                17.,
                                tint(ui),
                            );
                            title_text(
                                ui,
                                xy(row.min, 49., 0., row.width() - 52., row.height()),
                                "所有会话",
                                14.,
                                label,
                            );
                            if root.clicked() {
                                self.expanded = !self.expanded
                            }
                            root.context_menu(|ui| self.group_menu(ui, ""));
                            if self.expanded {
                                for gr in groups.iter().chain(std::iter::once(&V::Null)) {
                                    let g = t(gr);
                                    let items: Vec<_> =
                                        sessions.iter().filter(|s| s["group"] == g).collect();
                                    if items.is_empty()
                                        && (g.is_empty() || !q.is_empty() || self.filter > 0)
                                    {
                                        continue;
                                    }
                                    let folded = self.collapsed.contains(g) && q.is_empty();
                                    if !g.is_empty() {
                                        let (r, resp) = ui.allocate_exact_size(
                                            vec2(ui.available_width(), 38.),
                                            Sense::click(),
                                        );
                                        if resp.hovered() {
                                            ui.painter().rect_filled(r, 6., soft(ui));
                                        }
                                        text(
                                            ui,
                                            r.left_center() + vec2(9., 0.),
                                            Align2::LEFT_CENTER,
                                            if folded {
                                                ic::CARET_RIGHT
                                            } else {
                                                ic::CARET_DOWN
                                            },
                                            11.,
                                            dim,
                                        );
                                        text(
                                            ui,
                                            r.left_center() + vec2(25., 0.),
                                            Align2::LEFT_CENTER,
                                            if folded { ic::FOLDER } else { ic::FOLDER_OPEN },
                                            16.,
                                            tint(ui),
                                        );
                                        title_text(
                                            ui,
                                            xy(r.min, 46., 0., r.width() - 88., r.height()),
                                            g,
                                            13.5,
                                            dim,
                                        );
                                        let count = items.len().to_string();
                                        let chip = xy(r.min, r.width() - 35., 10., 28., 18.);
                                        ui.painter().rect_filled(
                                            chip,
                                            9.,
                                            dim.gamma_multiply(0.10),
                                        );
                                        text(
                                            ui,
                                            chip.center(),
                                            Align2::CENTER_CENTER,
                                            &count,
                                            11.5,
                                            dim,
                                        );
                                        if resp.clicked() && !self.collapsed.remove(g) {
                                            self.collapsed.insert(g.into());
                                        }
                                        resp.on_hover_text(g)
                                            .context_menu(|ui| self.group_menu(ui, g));
                                    }
                                    if !folded {
                                        if items.is_empty() {
                                            let (r, _) = ui.allocate_exact_size(
                                                vec2(ui.available_width(), 26.),
                                                Sense::hover(),
                                            );
                                            text(
                                                ui,
                                                r.left_center() + vec2(46., 0.),
                                                Align2::LEFT_CENTER,
                                                "暂无会话",
                                                12.,
                                                dim,
                                            );
                                        }
                                        for s in items {
                                            self.row(ui, s)
                                        }
                                    }
                                }
                            }
                            let (blank, resp) = ui.allocate_exact_size(
                                ui.available_size().max(vec2(1., 38.)),
                                Sense::click(),
                            );
                            resp.context_menu(|ui| self.group_menu(ui, ""));
                            if self.expanded && sessions.is_empty() && blank.height() > 128. {
                                let pt = blank.center_top() + vec2(0., 42.);
                                text(ui, pt, Align2::CENTER_CENTER, ic::FOLDER_OPEN, 24., dim);
                                text(
                                    ui,
                                    pt + vec2(0., 31.),
                                    Align2::CENTER_CENTER,
                                    if !q.is_empty() {
                                        "没有匹配的会话或分组"
                                    } else {
                                        [
                                            "还没有保存的会话",
                                            "收藏常用服务器，快速找到它们",
                                            "连接记录将显示在这里",
                                        ][self.filter]
                                    },
                                    12.,
                                    dim,
                                );
                                if self.filter == 0
                                    && q.is_empty()
                                    && control(
                                        ui,
                                        Rect::from_center_size(pt + vec2(0., 62.), vec2(132., 28.)),
                                        "创建第一个连接",
                                        "",
                                        Link,
                                        12.,
                                    )
                                    .clicked()
                                {
                                    self.create("")
                                }
                            }
                        });
                });
                rule(ui, area.bottom() - 89., o.x, w);
                let new = xy(o, 12., h - 76., w - 24., 34.);
                if control(ui, new, "", "新建会话", Outline, 13.).clicked() {
                    self.create("")
                }
                text(
                    ui,
                    new.left_center() + vec2(11., 0.),
                    Align2::LEFT_CENTER,
                    &format!("{}  新建会话", ic::PLUS),
                    13.5,
                    label,
                );
                text(
                    ui,
                    new.right_center() - vec2(10., 0.),
                    Align2::RIGHT_CENTER,
                    "⌘ N",
                    11.,
                    dim,
                );
                for (x, cap, op) in [
                    (10., format!("{}  导入", ic::UPLOAD_SIMPLE), "导入会话"),
                    (67., format!("{}  导出", ic::DOWNLOAD_SIMPLE), "导出会话"),
                ] {
                    if control(ui, xy(o, x, h - 35., 52., 26.), &cap, op, Tool, 12.).clicked() {
                        self.action(op)
                    }
                }
                for (x, cap, op) in [
                    (w - 65., ic::SHIELD_CHECK, "主机指纹"),
                    (w - 36., ic::QUESTION, "关于 winshaw 与快捷键"),
                ] {
                    if control(ui, xy(o, x, h - 35., 26., 26.), cap, op, Tool, 14.).clicked() {
                        self.action(op)
                    }
                }
            });
        let width = panel.response.rect.width().round().clamp(232., 540.) as u64;
        if ctx.input(|i| i.pointer.any_released()) && width != saved {
            self.send(json!({"op":"saveSettings","input":{"sidebarWidth":width}}))
        }
    }
    pub(super) fn welcome(&mut self, ui: &mut Ui) {
        use Style::*;
        let area = ui.available_rect_before_wrap();
        let pad = if area.width() < 600. { 16. } else { 26. };
        let dark = ui.visuals().dark_mode;
        let (top, bottom) = if dark {
            (Color::from_rgb(31, 37, 47), Color::from_rgb(25, 30, 38))
        } else {
            (
                Color::from_rgb(247, 250, 255),
                Color::from_rgb(236, 241, 248),
            )
        };
        depth::gradient(ui, area, 0, top, bottom);
        let o = area.min + vec2(pad, 0.);
        let width = area.width() - pad * 2.;
        let dim = muted(ui);
        let ink = ui.visuals().text_color();
        let r = xy(o, 0., 0., width, area.height());
        ui.scope_builder(e::UiBuilder::new().max_rect(r), |ui| {
            ui.spacing_mut().item_spacing = vec2(0., 0.);
            ScrollArea::vertical()
                .id_salt("home-list")
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    let r = bar(ui, 131.);
                    let o = r.min;
                    mark(ui, xy(o, 1., 19., 44., 44.));
                    wordmark(ui, o + vec2(57., 41.), 25., ink);
                    if r.width() > 414. {
                        text(
                            ui,
                            o + vec2(182., 41.),
                            Align2::LEFT_CENTER,
                            "SSH 终端与 SFTP 文件工作区",
                            14.,
                            dim,
                        )
                    }
                    for (x, icon, op) in [
                        (0., ic::PLUS, "新建会话"),
                        (107., ic::FOLDER_OPEN, "导入会话"),
                        (214., ic::TERMINAL, "本地终端"),
                    ] {
                        if x + 99. > r.width() {
                            continue;
                        }
                        if control(
                            ui,
                            xy(o, x, 74., 99., 34.),
                            &format!("{icon}  {op}"),
                            "",
                            if op == "新建会话" {
                                Primary
                            } else {
                                Outline
                            },
                            13.5,
                        )
                        .clicked()
                        {
                            self.action(if op == "本地终端" {
                                "新建本地终端"
                            } else {
                                op
                            })
                        }
                    }
                    if !self.ai && r.width() >= 665. {
                        let launcher = xy(o, r.width() - 310., 21., 310., 85.);
                        let hit = ui
                            .interact(launcher, ui.id().with("ask-ai"), Sense::click())
                            .on_hover_cursor(e::CursorIcon::PointingHand);
                        let face = ui.visuals().window_fill;
                        let accent = tint(ui);
                        let violet = Color::from_rgb(124, 111, 236);
                        ui.painter()
                            .add(depth::shadow(dark, 3, 12, 18).as_shape(launcher, 14));
                        depth::gradient(
                            ui,
                            launcher,
                            14,
                            face.lerp_to_gamma(accent, 0.07),
                            face.lerp_to_gamma(violet, 0.13),
                        );
                        depth::rim(
                            ui,
                            launcher,
                            14,
                            if hit.hovered() {
                                accent
                            } else {
                                face.lerp_to_gamma(violet, 0.29)
                            },
                        );
                        assistant::view::emblem(ui, launcher.left_center() + vec2(48., 2.), 0.72);
                        title_text(
                            ui,
                            xy(launcher.min, 96., 17., 178., 26.),
                            "AI 助手",
                            15.,
                            ink,
                        );
                        single_line(
                            ui,
                            xy(launcher.min, 96., 43., 188., 23.),
                            "生成命令、排查报错、分析日志",
                            12.,
                            dim,
                            false,
                        );
                        text(
                            ui,
                            launcher.right_center() - vec2(19., 0.),
                            Align2::CENTER_CENTER,
                            ic::ARROW_UP_RIGHT,
                            17.,
                            accent,
                        );
                        if hit.clicked() {
                            self.action("AI 助手");
                        }
                    }

                    let saved = list(&self.state()["sessions"]).to_vec();
                    let mut recent: Vec<_> = saved
                        .iter()
                        .filter(|s| s["lastConnected"].is_number())
                        .cloned()
                        .collect();
                    recent.sort_by_key(|s| std::cmp::Reverse(s["lastConnected"].as_u64()));
                    for (icon, label, data, limit, note) in [
                        (
                            ic::CLOCK,
                            "最近连接",
                            &recent,
                            6,
                            "连接过的会话将显示在这里。",
                        ),
                        (
                            ic::FOLDER,
                            "已保存的会话",
                            &saved,
                            8,
                            "新建 SSH 会话，或导入已有配置。",
                        ),
                    ] {
                        let header = bar(ui, 46.);
                        let height = if data.is_empty() {
                            51.
                        } else {
                            data.len().min(limit) as f32 * 46. + 6.
                        };
                        let card = header.with_max_y(header.bottom() + height);
                        depth::card(ui, card, 13);
                        let pt = header.left_center() + vec2(17., 0.);
                        text(ui, pt, Align2::LEFT_CENTER, icon, 18., tint(ui));
                        title_text(
                            ui,
                            xy(header.min, 43., 0., header.width() - 105., 46.),
                            label,
                            14.,
                            ink,
                        );
                        let badge = xy(header.min, header.width() - 50., 13., 33., 20.);
                        ui.painter()
                            .rect_filled(badge, 10., ui.visuals().selection.bg_fill);
                        text(
                            ui,
                            badge.center(),
                            Align2::CENTER_CENTER,
                            &data.len().to_string(),
                            12.,
                            tint(ui),
                        );
                        rule(
                            ui,
                            header.bottom(),
                            header.left() + 16.,
                            header.width() - 32.,
                        );
                        if data.is_empty() {
                            let empty = bar(ui, height);
                            single_line(ui, empty.shrink2(vec2(18., 0.)), note, 13., dim, false);
                        }
                        for session in data.iter().take(limit) {
                            let (row, res) = ui.allocate_exact_size(
                                vec2(ui.available_width(), 46.),
                                Sense::click(),
                            );
                            let rect = row.shrink2(vec2(8., 3.));
                            if res.hovered() {
                                ui.painter()
                                    .rect_filled(rect, 6., ui.visuals().selection.bg_fill);
                            }
                            let pt = rect.left_center();
                            if let Some(tex) = self.icon(ui, session) {
                                ui.painter().image(
                                    tex,
                                    Rect::from_center_size(pt + vec2(17., 0.), vec2(19., 19.)),
                                    Rect::from_min_max(Pos2::ZERO, e::pos2(1., 1.)),
                                    Color::WHITE,
                                );
                            } else {
                                text(
                                    ui,
                                    pt + vec2(17., 0.),
                                    Align2::CENTER_CENTER,
                                    ic::TERMINAL_WINDOW,
                                    19.,
                                    dim,
                                )
                            }
                            let wide = rect.width() > 375.;
                            let name_width = if wide {
                                (rect.width() * 0.39).min(365.)
                            } else {
                                rect.width() - 75.
                            };
                            title_text(
                                ui,
                                xy(rect.min, 42., 0., name_width, 40.),
                                t(&session["name"]),
                                13.5,
                                ink,
                            );
                            if wide {
                                let addr = format!(
                                    "{}@{}:{}",
                                    t(&session["username"]),
                                    t(&session["host"]),
                                    session["port"]
                                );
                                let x = name_width + 58.;
                                let ssh = rect.width() > 520.;
                                single_line(
                                    ui,
                                    xy(
                                        rect.min,
                                        x,
                                        0.,
                                        rect.width() - x - if ssh { 95. } else { 32. },
                                        40.,
                                    ),
                                    &addr,
                                    12.,
                                    dim,
                                    false,
                                );
                                if ssh {
                                    let protocol = xy(rect.min, rect.width() - 85., 10., 44., 20.);
                                    ui.painter().rect_filled(protocol, 6., chrome(dark));
                                    text(
                                        ui,
                                        protocol.center(),
                                        Align2::CENTER_CENTER,
                                        "SSH",
                                        11.,
                                        dim,
                                    );
                                }
                            }
                            text(
                                ui,
                                rect.right_center() - vec2(15., 0.),
                                Align2::CENTER_CENTER,
                                ic::CARET_RIGHT,
                                12.,
                                dim,
                            );

                            if res.on_hover_cursor(e::CursorIcon::PointingHand).clicked() {
                                self.connect(session, None)
                            }
                        }
                        if !data.is_empty() {
                            ui.add_space(6.);
                        }
                        ui.add_space(18.);
                    }
                    let gap = (ui.available_height() - 41.).max(0.);
                    ui.add_space(gap);
                    let footer = bar(ui, 41.);
                    let foot = footer.top();
                    let width = footer.width();
                    rule(ui, foot, o.x, width);
                    text(
                        ui,
                        e::pos2(o.x, foot + 20.),
                        Align2::LEFT_CENTER,
                        &format!("{}  SSH2 · SFTP", ic::LOCK_KEY),
                        12.,
                        dim,
                    );
                    if control(
                        ui,
                        e::Rect::from_min_size(
                            e::pos2(o.x + width - 95., foot + 5.),
                            vec2(95., 30.),
                        ),
                        "快捷键与关于",
                        "",
                        Link,
                        12.,
                    )
                    .clicked()
                    {
                        self.action("关于 winshaw 与快捷键")
                    }
                });
        });
    }
    pub(super) fn statusbar(&mut self, ctx: &Context) {
        e::TopBottomPanel::bottom("status")
            .exact_height(27.)
            .frame(Frame::new().fill(chrome(ctx.style().visuals.dark_mode)))
            .show(ctx, |ui| {
                let r = bar(ui, 27.);
                depth::bar_surface(ui, r, false);
                let dim = muted(ui);
                let current = self.current().map(|i| &self.tabs[i]);
                let status = current.map(|tab| tab.status).unwrap_or("未连接");
                ui.painter().circle_filled(
                    r.left_center() + vec2(15., 0.),
                    2.4,
                    if status == "已连接" { GREEN } else { dim },
                );
                text(
                    ui,
                    r.left_center() + vec2(23., 0.),
                    Align2::LEFT_CENTER,
                    status,
                    12.,
                    dim,
                );
                if let Some(tab) = current {
                    let (y, x) = tab.parser.screen().size();
                    text(
                        ui,
                        r.left_center() + vec2(82., 0.),
                        Align2::LEFT_CENTER,
                        &format!("{}     {x} × {y}", self.title()),
                        11.8,
                        dim,
                    );
                    if tab.modem
                        && control(
                            ui,
                            Rect::from_center_size(r.center(), vec2(162., 24.)),
                            "取消 ZMODEM 传输",
                            "",
                            Style::Link,
                            12.,
                        )
                        .clicked()
                    {
                        self.send(json!({"op":"cancelZ","tab":self.active}))
                    }
                }
                text(
                    ui,
                    r.right_center() - vec2(14., 0.),
                    Align2::RIGHT_CENTER,
                    &format!(
                        "{}  机密安全存储     UTF-8     winshaw {}",
                        ic::LOCK_KEY,
                        env!("CARGO_PKG_VERSION")
                    ),
                    11.6,
                    dim,
                );
            });
    }
    pub(super) fn strips(&mut self, ctx: &Context) {
        let bg = chrome(ctx.style().visuals.dark_mode);
        e::TopBottomPanel::bottom("transfer-bar")
            .exact_height(if self.show_jobs { 164. } else { 37. })
            .frame(Frame::new().fill(bg))
            .show(ctx, |ui| {
                let r = bar(ui, 37.);
                let ink = ui.visuals().text_color();
                let dim = muted(ui);
                let count = self.jobs.iter().filter(|j| j["done"] != true).count();
                text(
                    ui,
                    r.left_center() + vec2(14., 0.),
                    Align2::LEFT_CENTER,
                    &format!("{}  传输队列", ic::LIST_CHECKS),
                    13.,
                    ink,
                );
                let badge = xy(r.min, 93., 10., 19., 17.);
                ui.painter().rect_filled(badge, 4., soft(ui));
                text(
                    ui,
                    badge.center(),
                    Align2::CENTER_CENTER,
                    &count.to_string(),
                    11.,
                    dim,
                );
                let deleting = self
                    .jobs
                    .iter()
                    .find(|j| j["kind"] == "remove" && j["done"] != true);
                let desc = deleting
                    .or(self.jobs.first())
                    .map(|j| t(&j["message"]))
                    .unwrap_or("暂无传输任务");
                ui.painter_at(r.shrink2(vec2(121., 0.))).text(
                    r.left_center() + vec2(123., 0.),
                    Align2::LEFT_CENTER,
                    desc,
                    FontId::proportional(12.),
                    dim,
                );
                text(
                    ui,
                    r.right_center() - vec2(14., 0.),
                    Align2::RIGHT_CENTER,
                    if self.show_jobs {
                        ic::CARET_DOWN
                    } else {
                        ic::CARET_UP
                    },
                    12.,
                    dim,
                );
                let mut toggle = r;
                if let Some(j) = deleting {
                    toggle.max.x -= 119.;
                    if control(
                        ui,
                        xy(r.min, r.width() - 116., 5., 82., 27.),
                        "停止删除",
                        "已删除的项目无法恢复",
                        Style::Outline,
                        12.,
                    )
                    .clicked()
                    {
                        self.io
                            .send(json!({"op":"control","id":j["id"],"action":"cancel"}));
                    }
                }
                if ui
                    .interact(toggle, "transfer-toggle".into(), Sense::click())
                    .clicked()
                {
                    self.show_jobs = !self.show_jobs
                }
                if self.show_jobs {
                    self.queue(ui)
                }
            });
        if self.file_view {
            return;
        }
        e::TopBottomPanel::bottom("quick-command")
            .exact_height(35.)
            .frame(Frame::new().fill(bg))
            .show(ctx, |ui| {
                let r = bar(ui, 35.);
                depth::bar_surface(ui, r, false);
                let o = r.min;
                if control(
                    ui,
                    xy(o, 9., 3., 80., 29.),
                    &format!("{}  快速命令", ic::FILE_CODE),
                    "管理命令片段",
                    Style::Plain,
                    12.,
                )
                .clicked()
                {
                    self.action("命令片段")
                }
                let mut x = 92.;
                for item in list(&self.state()["snippets"]).to_vec() {
                    let label = format!("{}  {}", ic::FILE_TEXT, t(&item["name"]));
                    let w = ui
                        .painter()
                        .layout_no_wrap(label.clone(), FontId::proportional(12.), muted(ui))
                        .size()
                        .x
                        + 15.;
                    if x + w > r.width() - 35. {
                        break;
                    }
                    if control(
                        ui,
                        xy(o, x, 3., w, 29.),
                        &label,
                        "载入命令，手动发送",
                        Style::Plain,
                        12.,
                    )
                    .clicked()
                    {
                        self.command = t(&item["command"]).into();
                        self.multiline = true
                    }
                    x += w;
                }
                if control(
                    ui,
                    xy(o, r.width() - 34., 4., 27., 27.),
                    if self.multiline {
                        ic::CARET_UP
                    } else {
                        ic::CARET_DOWN
                    },
                    "组合输入",
                    Style::Tool,
                    13.,
                )
                .clicked()
                {
                    self.action("组合输入")
                }
            });
    }
}
