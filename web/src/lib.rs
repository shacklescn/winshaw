use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use egui::{
    self as e, vec2, Align, Button, Color32 as Color, Context, Frame, RichText as R, ScrollArea,
    Stroke, TextEdit, Ui,
};
use egui_phosphor::regular as ic;
use serde_json::{json, Value as V};
use std::collections::{HashMap, HashSet, VecDeque};
mod chrome;
use chrome::*;
mod depth;
mod dialogs;
mod files;
mod terminal;
use files::Pane;
use terminal::Tab;
include!(concat!(env!("OUT_DIR"), "/systems.rs"));
const BLUE: Color = Color::from_rgb(32, 95, 208);
const GREEN: Color = Color::from_rgb(28, 175, 131);
const DIM: Color = Color::from_rgb(83, 100, 123);
const INK: Color = Color::from_rgb(28, 41, 62);
const BG: Color = Color::from_rgb(241, 244, 249);
const EDGE: Color = Color::from_rgb(202, 211, 225);
fn t(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn btn(ui: &mut Ui, label: &str, help: &str) -> bool {
    ui.add(
        Button::new(R::new(label).size(18.))
            .min_size(vec2(28., 28.))
            .frame(false),
    )
    .on_hover_text(help)
    .clicked()
}
fn primary(ui: &mut Ui, s: impl Into<String>) -> bool {
    ui.add(
        Button::new(R::new(s.into()).color(Color::WHITE).strong())
            .fill(BLUE)
            .corner_radius(6.)
            .min_size(vec2(84., 30.)),
    )
    .clicked()
}
fn field(ui: &mut Ui, v: &mut V, key: &str, label: &str, password: bool) {
    ui.horizontal(|ui| {
        ui.add_sized([88., 24.], e::Label::new(label));
        let mut text = t(&v[key]).to_owned();
        if ui
            .add(
                TextEdit::singleline(&mut text)
                    .password(password)
                    .desired_width(ui.available_width()),
            )
            .changed()
        {
            v[key] = text.into()
        }
    });
}
fn multi(ui: &mut Ui, v: &mut V, key: &str, rows: usize, hint: &str) {
    let mut text = t(&v[key]).to_owned();
    if ui
        .add(
            TextEdit::multiline(&mut text)
                .desired_rows(rows)
                .desired_width(f32::INFINITY)
                .hint_text(hint)
                .font(e::TextStyle::Monospace),
        )
        .changed()
    {
        v[key] = text.into()
    }
}
fn toggle(ui: &mut Ui, v: &mut V, key: &str, title: &str) {
    let mut val = v[key] == true;
    if ui.checkbox(&mut val, title).changed() {
        v[key] = val.into()
    }
}
fn number(ui: &mut Ui, v: &mut V, k: &str, min: u32, max: u32) {
    let mut n = v[k].as_u64().unwrap_or_default() as u32;
    if ui.add(e::DragValue::new(&mut n).range(min..=max)).changed() {
        v[k] = json!(n)
    }
}
fn download(name: &str, b: &[u8]) -> V {
    json!({"event":"download","name":name,"data":B64.encode(b)})
}
pub trait Transport {
    fn send(&mut self, msg: V);
    fn poll(&mut self) -> Option<V>;
    fn pick(&mut self, kind: &str);
    fn save(&mut self, msg: V);
}
fn apply_theme(ctx: &Context, dark: bool) {
    let mut visual = if dark {
        e::Visuals::dark()
    } else {
        e::Visuals::light()
    };
    visual.widgets.noninteractive.corner_radius = 6.into();
    visual.widgets.inactive.corner_radius = 6.into();
    visual.widgets.hovered.corner_radius = 6.into();
    visual.widgets.active.corner_radius = 6.into();
    visual.window_corner_radius = 13.into();
    visual.window_shadow = depth::shadow(dark, 12, 38, 70);
    visual.popup_shadow = depth::shadow(dark, 5, 18, 50);
    visual.window_stroke = Stroke::new(1., if dark { Color::from_gray(87) } else { EDGE });
    if dark {
        visual.panel_fill = Color::from_rgb(32, 35, 41);
        visual.window_fill = Color::from_rgb(41, 46, 54);
        visual.extreme_bg_color = Color::from_rgb(32, 36, 43);
        visual.override_text_color = Some(Color::from_rgb(237, 240, 245));
        visual.widgets.noninteractive.bg_stroke = Stroke::new(1., Color::from_rgb(66, 74, 86));
        visual.widgets.inactive.bg_fill = Color::from_rgb(52, 60, 72);
        visual.widgets.inactive.weak_bg_fill = visual.widgets.inactive.bg_fill;
        visual.widgets.inactive.bg_stroke = Stroke::new(1., Color::from_rgb(77, 86, 103));
    }
    if !dark {
        visual.panel_fill = Color::WHITE;
        visual.window_fill = Color::WHITE;
        visual.override_text_color = Some(INK);
        visual.widgets.inactive.bg_fill = BG;
        visual.widgets.inactive.weak_bg_fill = BG;
        visual.widgets.noninteractive.bg_stroke = Stroke::new(1., EDGE);
        visual.widgets.inactive.bg_stroke = Stroke::new(1., EDGE);
        visual.extreme_bg_color = Color::WHITE;
    }
    visual.selection.bg_fill = if dark {
        Color::from_rgb(39, 70, 112)
    } else {
        Color::from_rgb(227, 237, 255)
    };
    visual.selection.stroke = Stroke::new(1., BLUE);
    ctx.set_visuals(visual);
}
pub struct App {
    io: Box<dyn Transport>,
    web: bool,
    login: bool,
    focus_login: bool,
    password: String,
    ready: bool,
    data: V,
    tabs: Vec<Tab>,
    active: String,
    serial: u64,
    drag: Option<terminal::TabDrag>,
    split: Option<String>,
    broadcast: bool,
    sidebar: bool,
    expanded: bool,
    collapsed: HashSet<String>,
    search: String,
    filter: usize,
    logos: HashMap<String, e::TextureHandle>,
    file_view: bool,
    panes: [Pane; 2],
    jobs: Vec<V>,
    conflict: String,
    seq: u64,
    dialog: String,
    form: V,
    prompts: VecDeque<V>,
    credential: dialogs::Credential,
    chosen: HashSet<String>,
    saving: bool,
    status: String,
    alert: String,
    font: u16,
    focus: bool,
    ai: bool,
    question: V,
    reply: String,
    working: bool,
    ai_seq: u64,
    ai_tab: String,
    draft_target: Option<String>,
    find: bool,
    term_search: terminal::Search,
    multiline: bool,
    command: String,
    zoom_time: f64,
    address: String,
    show_jobs: bool,
    save_connect: bool,
    search_focus: bool,
}
impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, io: Box<dyn Transport>, web: bool) -> Self {
        let ctx = &cc.egui_ctx;
        let mut fonts = e::FontDefinitions::default();
        egui_phosphor::add_to_fonts(&mut fonts, egui_phosphor::Variant::Regular);
        fonts.font_data.insert(
            "Noto".into(),
            e::FontData::from_static(include_bytes!("../../assets/NotoSansSC.ttf"))
                .tweak(e::FontTweak {
                    scale: 1.015,
                    ..Default::default()
                })
                .into(),
        );
        for f in [e::FontFamily::Proportional, e::FontFamily::Monospace] {
            fonts.families.get_mut(&f).unwrap().push("Noto".into())
        }
        // Use one face for Latin, CJK and digits in names. Retain symbol fallbacks.
        let mut titles = fonts.families[&e::FontFamily::Proportional].clone();
        titles.retain(|name| name != "Noto");
        titles.insert(0, "Noto".into());
        fonts.families.insert(title_family(), titles);
        ctx.set_fonts(fonts);
        apply_theme(ctx, false);
        ctx.options_mut(|o| o.zoom_with_keyboard = false);
        ctx.style_mut(|style| {
            style.spacing.item_spacing = vec2(6., 7.);
            style.spacing.button_padding = vec2(11., 7.);
            style.spacing.interact_size.y = 25.;
            for ty in [e::TextStyle::Body, e::TextStyle::Button] {
                style.text_styles.insert(ty, e::FontId::proportional(14.));
            }
        });
        Self {
            io,
            web,
            login: false,
            focus_login: false,
            password: String::new(),
            ready: false,
            data: V::Null,
            tabs: vec![],
            active: String::new(),
            serial: 0,
            drag: None,
            split: None,
            broadcast: false,
            sidebar: true,
            expanded: true,
            collapsed: Default::default(),
            search: String::new(),
            filter: 0,
            logos: HashMap::new(),
            file_view: false,
            panes: Default::default(),
            jobs: vec![],
            conflict: "skip".into(),
            seq: 0,
            dialog: String::new(),
            form: V::Null,
            prompts: VecDeque::new(),
            credential: dialogs::Credential::default(),
            chosen: Default::default(),
            saving: false,
            status: "正在连接工作区".into(),
            alert: String::new(),
            font: 14,
            focus: false,
            ai: false,
            question: json!({"mode":"command"}),
            reply: String::new(),
            working: false,
            ai_seq: 0,
            ai_tab: String::new(),
            draft_target: None,
            find: false,
            term_search: Default::default(),
            multiline: false,
            command: String::new(),
            zoom_time: -1.,
            address: String::new(),
            show_jobs: false,
            save_connect: false,
            search_focus: false,
        }
    }
    fn send(&mut self, v: V) {
        self.io.send(v)
    }
    fn state(&self) -> &V {
        &self.data["state"]
    }
    fn current(&self) -> Option<usize> {
        self.tabs.iter().position(|tab| tab.id == self.active)
    }
    fn session(&self, id: &str) -> V {
        list(&self.state()["sessions"])
            .iter()
            .find(|s| s["id"] == id)
            .cloned()
            .unwrap_or(V::Null)
    }
    fn handle(&mut self, v: V, ctx: &Context) {
        match t(&v["event"]) {
            "login" => {
                self.login = true;
                self.focus_login = true;
                self.status.clear()
            }
            "state" => {
                if !self.ready {
                    self.ready = true;
                    self.saving = false;
                    self.login = false;
                    self.password.clear();
                    self.status = "就绪".into();
                    if v["migrated"] == true {
                        self.status = "已迁移 0.4.7 配置".into();
                    }
                    if let Some(error) = v["migrationError"].as_str() {
                        self.alert = error.into();
                    }
                    if let Some(error) = v["keyError"].as_str() {
                        self.alert = error.into()
                    }
                    self.panes[0].path = t(&v["state"]["settings"]["localPath"]).into();
                }
                self.font = v["state"]["settings"]["fontSize"].as_u64().unwrap_or(14) as u16;
                let connect = v["request"] == "form" && self.save_connect;
                let once = self.form.get("secret").cloned().unwrap_or_default();
                if v["request"] == "form" {
                    self.dismiss();
                    self.status = "已保存".into()
                }
                if v["request"] == "key" {
                    self.open("SSH 密钥", json!({}))
                }
                let dark = v["state"]["settings"]["theme"] == "dark";
                apply_theme(ctx, dark);
                self.data = v;
                if connect {
                    if let Some(s) = list(&self.state()["sessions"]).last().cloned() {
                        self.connect_once(&s, None, once)
                    }
                }
            }
            "terminal" | "closed" | "ready" | "modem" => {
                let Some(i) = self.tabs.iter().position(|x| x.id == v["tab"]) else {
                    return;
                };
                let tab = &mut self.tabs[i];
                match t(&v["event"]) {
                    "terminal" => {
                        if let Ok(bytes) = B64.decode(t(&v["data"])) {
                            tab.output(&bytes)
                        }
                    }
                    "ready" => {
                        tab.cancelled = false;
                        tab.status = "已连接";
                        self.status = "已连接".into();
                        if self.file_view && self.active == tab.id {
                            self.refresh(1)
                        }
                    }
                    "closed" => {
                        tab.status = "已断开";
                        tab.modem = false;
                        tab.cancelled = v["cancelled"] == true;
                        if tab.cancelled {
                            // Keep intentional cancellation out of both the log and error dialog.
                            self.status = "已取消连接".into();
                        } else {
                            self.status = format!("已断开  {}", t(&v["message"]));
                            tab.output(
                                format!("\r\n\x1b[90m[{}]\x1b[0m\r\n", self.status).as_bytes(),
                            );
                            if !t(&v["message"]).is_empty() {
                                self.alert = t(&v["message"]).to_owned();
                            }
                        }
                        if self.prompts.front().is_some_and(|p| p["tab"] == v["tab"]) {
                            self.credential = Default::default();
                        }
                        self.prompts.retain(|p| p["tab"] != v["tab"]);
                    }
                    _ => {
                        tab.modem = v["active"] == true;
                        self.status = t(&v["message"]).into()
                    }
                }
            }
            "prompt" => self.prompts.push_back(v),
            "error" => {
                if v["op"] == "askAi" {
                    if v["seq"] != self.ai_seq {
                        return;
                    }
                    self.working = false;
                }
                self.saving = false;
                self.focus_login = self.login;
                self.alert = t(&v["message"]).into();
            }
            "ai" => {
                if v["seq"] != self.ai_seq {
                    return;
                }
                self.working = false;
                self.reply = t(&v["text"]).into()
            }
            "list" => {
                let i = usize::from(v["side"] == "remote");
                if v["seq"] == self.panes[i].seq {
                    self.panes[i].update(&v)
                }
            }
            "refresh" => {
                self.arrival(&v);
                if v["request"] == "form" {
                    self.dismiss()
                }
                self.refresh_all()
            }
            "progress" => {
                if v["done"] == true {
                    self.status = t(&v["message"]).to_owned();
                    if v["kind"] == "remove" {
                        if v["success"] == false {
                            self.show_jobs = true;
                        }
                        if v["side"] == "local" {
                            self.refresh(0)
                        } else if v["tab"] == self.active {
                            self.refresh(1)
                        }
                    } else {
                        self.arrival(&v);
                        self.refresh_all()
                    }
                }
                self.jobs.retain(|j| j["id"] != v["id"]);
                self.jobs.insert(0, v);
            }
            "editor" => self.open("编辑文件", v["doc"].clone()),
            "download" => {
                self.io.save(v);
                if self.dialog == "导出会话" {
                    self.dismiss()
                }
            }
            "picked" => self.picked(v),
            "offline" => {
                self.credential = Default::default();
                self.prompts.clear();
                self.ready = false;
                self.login = false;
                self.status = "服务连接已断开，请刷新页面重新登录".into()
            }
            _ => {}
        }
    }
    fn open(&mut self, name: &str, form: V) {
        self.dialog = name.into();
        self.form = form;
        self.saving = false;
        self.chosen.clear();
        self.save_connect = false;
        self.alert.clear()
    }
    fn dismiss(&mut self) {
        self.save_connect = false;
        self.dialog.clear();
        self.form = V::Null;
        self.saving = false;
        self.chosen.clear();
        self.alert.clear()
    }
    fn create(&mut self, group: &str) {
        self.open("新建会话",json!({"name":"","host":"","port":22,"username":"root","group":group,"auth":"password","keepalive":30,"remotePath":".","tunnels":[]}))
    }
    fn select(&mut self, id: String) {
        if self.active != id {
            if self.split.as_ref() == Some(&id) {
                self.split = Some(self.active.clone())
            }
            self.active = id;
            self.panes[1] = Pane::default();
            if let Some(i) = self.current() {
                self.panes[1].path = t(&self.session(&self.tabs[i].session)["remotePath"]).into()
            }
            if self.file_view {
                self.refresh(1)
            }
        }
    }
    fn connect(&mut self, s: &V, duplicate: Option<String>) {
        self.connect_once(s, duplicate, V::Null)
    }
    fn connect_once(&mut self, s: &V, duplicate: Option<String>, once: V) {
        self.serial += 1;
        let id = self.serial.to_string();
        let name = if s.is_null() {
            format!("本地终端 {}", id)
        } else {
            t(&s["name"]).to_string()
        };
        self.tabs
            .push(Tab::new(id.clone(), name, t(&s["id"]).into()));
        self.file_view = false;
        self.select(id.clone());
        self.send(json!({"op":"connect","id":s["id"],"tab":id,"duplicate":duplicate,"once":once}));
    }
    fn reconnect(&mut self) {
        if let Some(i) = self.current() {
            let tab = &mut self.tabs[i];
            let (rows, cols) = tab.parser.screen().size();
            tab.cancelled = false;
            tab.status = "连接中";
            let msg = json!({"op":"connect","id":tab.session,"tab":tab.id,"rows":rows,"cols":cols});
            self.send(msg)
        }
    }
    fn close(&mut self, id: &str) {
        if let Some(i) = self.tabs.iter().position(|x| x.id == id) {
            self.send(json!({"op":"disconnect","tab":id}));
            self.tabs.remove(i);
            if self.split.as_deref() == Some(id) {
                self.split = None
            }
            if self.active == id {
                let next = self
                    .split
                    .take()
                    .or_else(|| {
                        self.tabs
                            .get(i.min(self.tabs.len().saturating_sub(1)))
                            .map(|v| v.id.clone())
                    })
                    .unwrap_or_default();
                self.select(next)
            }
            if self.tabs.is_empty() {
                self.focus = false;
                self.broadcast = false;
                self.file_view = false
            }
        }
    }
    fn input(&mut self, data: &str) {
        for tab in &mut self.tabs {
            if (tab.id == self.active || self.broadcast) && tab.status == "已连接" {
                tab.parser.screen_mut().set_scrollback(0);
                self.io.send(json!({"op":"input","tab":tab.id,"data":data}))
            }
        }
    }
    fn zoom(&mut self, delta: i16) {
        self.font = if delta == 0 {
            13
        } else {
            (self.font as i16 + delta).clamp(10, 28) as u16
        };
        self.send(json!({"op":"saveSettings","input":{"fontSize":self.font}}));
    }
    fn shortcuts(&mut self, ctx: &Context) {
        if self.drag.is_some()
            && ctx.input_mut(|i| i.consume_key(e::Modifiers::NONE, e::Key::Escape))
        {
            self.drag = None;
            return;
        }
        if !self.dialog.is_empty() || !self.prompts.is_empty() || !self.ready {
            return;
        }
        let hit = |k| ctx.input_mut(|i| i.consume_key(e::Modifiers::COMMAND, k));
        use e::Key::*;
        if hit(K) {
            self.action("搜索会话")
        }
        if hit(Num1) {
            self.action("终端")
        }
        if hit(Num2) {
            self.action("文件管理")
        }
        if hit(W) {
            self.close(&self.active.clone())
        }
        if hit(T) {
            self.connect(&serde_json::Value::Null, None)
        }
        if hit(N) {
            self.create("")
        }
        if hit(Comma) {
            self.open("偏好设置", self.state()["settings"].clone())
        }
        if hit(F) {
            self.action("搜索终端")
        }
        if hit(Plus) || hit(Equals) {
            self.zoom(1)
        }
        if hit(Minus) {
            self.zoom(-1)
        }
        if hit(Num0) {
            self.zoom(0)
        }
        if self.find && ctx.input_mut(|i| i.consume_key(e::Modifiers::NONE, Escape)) {
            self.find = false;
        } else if ctx.input(|i| i.key_pressed(Escape)) {
            self.focus = false;
            self.find = false
        }
    }
    fn group_menu(&mut self, ui: &mut Ui, g: &str) {
        if ui.button("新建会话").clicked() {
            self.create(g);
            ui.close()
        }
        if ui.button("新建分组").clicked() {
            self.open("新建分组", json!({}));
            ui.close()
        }
        if !g.is_empty() {
            if ui.button("重命名分组").clicked() {
                self.open("重命名分组", json!({"name":g,"next":g}));
                ui.close()
            }
            if ui.button("移除分组，保留会话").clicked() {
                self.open("确认操作", json!({"op":"deleteGroup","name":g}));
                ui.close()
            }
        }
    }
    fn icon(&mut self, ui: &Ui, s: &V) -> Option<e::TextureId> {
        let sys = &s["remoteSystem"];
        let k = sys["distribution"].as_str().unwrap_or(t(&sys["family"]));
        if !self.logos.contains_key(k) {
            if let Some(bytes) = logo(k) {
                if let Ok(img) = image::load_from_memory(bytes) {
                    let rgba = img.to_rgba8();
                    let data = e::ColorImage::from_rgba_unmultiplied(
                        [rgba.width() as usize, rgba.height() as usize],
                        &rgba,
                    );
                    self.logos
                        .insert(k.into(), ui.ctx().load_texture(k, data, Default::default()));
                }
            }
        }
        self.logos.get(k).map(|tex| tex.id())
    }
    fn row(&mut self, ui: &mut Ui, s: &V) {
        let icon = self.icon(ui, s);
        let (rect, r) = ui.allocate_exact_size(vec2(ui.available_width(), 52.), e::Sense::click());
        let p = ui.painter_at(rect);
        let current = self
            .current()
            .is_some_and(|i| self.tabs[i].session == s["id"]);
        if current {
            depth::button(ui, rect.shrink(1.), Style::On, &r);
        } else if r.hovered() {
            p.rect_filled(rect.shrink(1.), 7., ui.visuals().selection.bg_fill);
        }
        let pt = rect.left_center() + vec2(24., 0.);
        if let Some(tex) = icon {
            p.image(
                tex,
                e::Rect::from_center_size(pt, vec2(21., 21.)),
                e::Rect::from_min_max(e::Pos2::ZERO, e::pos2(1., 1.)),
                Color::WHITE,
            );
        } else {
            p.text(
                pt,
                e::Align2::CENTER_CENTER,
                ic::MONITOR,
                e::FontId::proportional(21.),
                tint(ui),
            );
        }
        let mut name = xy(rect.min, 46., 4., rect.width() - 65., 23.);
        if s["favorite"] == true {
            text(
                ui,
                name.left_center(),
                e::Align2::LEFT_CENTER,
                "★",
                13.,
                Color::from_rgb(221, 145, 16),
            );
            name.min.x += 16.;
        }
        title_text(
            ui,
            name,
            t(&s["name"]),
            14.,
            if current {
                tint(ui)
            } else {
                ui.visuals().text_color()
            },
        );
        single_line(
            ui,
            xy(rect.min, 46., 27., rect.width() - 65., 19.),
            &format!("{}@{}", t(&s["username"]), t(&s["host"])),
            11.5,
            muted(ui),
            false,
        );
        if self
            .tabs
            .iter()
            .any(|tab| tab.session == s["id"] && tab.status == "已连接")
        {
            depth::indicator(&p, rect.right_center() - vec2(11., 0.), GREEN);
        }
        if r.double_clicked() {
            self.connect(s, None)
        }
        r.on_hover_ui(|ui| {
            ui.label(R::new(t(&s["name"])).family(title_family()).strong());
            ui.label(format!(
                "{}@{}:{}",
                t(&s["username"]),
                t(&s["host"]),
                s["port"]
            ));
            ui.weak("双击连接 · 右键管理");
        })
        .context_menu(|ui| {
            for action in ["连接", "编辑会话", "复制会话", "切换收藏", "删除会话"]
            {
                if ui.button(action).clicked() {
                    match action {
                        "连接" => self.connect(s, None),
                        "编辑会话" => self.open(action, s.clone()),
                        "复制会话" => {
                            let mut v = s.clone();
                            v.as_object_mut().unwrap().remove("id");
                            v["name"] = format!("{} 副本", t(&s["name"])).into();
                            self.open("新建会话", v)
                        }
                        "切换收藏" => {
                            let mut v = s.clone();
                            v["favorite"] = json!(s["favorite"] != true);
                            self.send(json!({"op":"saveSession","input":v}))
                        }
                        _ => self.open(
                            "确认操作",
                            json!({"op":"deleteSession","name":s["name"],"id":s["id"]}),
                        ),
                    }
                    ui.close()
                }
            }
        });
    }
}
impl App {
    fn ai_panel(&mut self, ctx: &Context) {
        e::SidePanel::right("ai")
            .default_width(326.)
            .width_range(260.0..=540.)
            .frame(
                Frame::new()
                    .inner_margin(14)
                    .fill(ctx.style().visuals.panel_fill),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        R::new(format!("{}  AI 助手", ic::SPARKLE))
                            .size(17.)
                            .strong(),
                    );
                    if btn(ui, ic::GEAR, "服务配置") {
                        self.open("AI 服务", self.data["ai"].clone())
                    }
                    if btn(ui, ic::X, "关闭") {
                        self.ai = false
                    }
                });
                ui.separator();
                ui.horizontal(|ui| {
                    for (mode, title) in [
                        ("command", "生成命令"),
                        ("error", "解释错误"),
                        ("logs", "日志分析"),
                    ] {
                        ui.selectable_value(&mut self.question["mode"], json!(mode), title);
                    }
                });
                multi(ui, &mut self.question, "prompt", 4, "输入问题");
                multi(
                    ui,
                    &mut self.question,
                    "context",
                    4,
                    "可选上下文，仅发送这里的文字和问题",
                );
                if ui.button("引用终端选区").clicked() {
                    if let Some(i) = self.current() {
                        self.question["context"] = self.tabs[i].selected().into()
                    }
                }
                ui.small("发送前请检查并移除敏感内容。回答不会自动执行。");
                if !self.working && primary(ui, "发送") {
                    let mut a = self.question.clone();
                    a["op"] = "askAi".into();
                    self.ai_seq += 1;
                    self.ai_tab.clone_from(&self.active);
                    self.reply.clear();
                    a["seq"] = self.ai_seq.into();
                    self.send(a);
                    self.working = true;
                }
                if self.working {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        if ui.button("停止生成").clicked() {
                            self.ai_seq += 1;
                            self.working = false;
                            self.send(json!({"op":"cancelAi"}));
                        }
                    });
                }
                if let Some(draft) = self
                    .reply
                    .split_once("```")
                    .and_then(|(_, s)| s.split_once('\n'))
                    .and_then(|(_, s)| s.split_once("```"))
                    .map(|(cmd, _)| cmd.trim())
                {
                    if ui
                        .add_enabled(
                            !self.active.is_empty() && self.ai_tab == self.active,
                            Button::new("在原终端预览命令"),
                        )
                        .clicked()
                    {
                        self.command = draft
                            .chars()
                            .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
                            .collect();
                        self.broadcast = false;
                        self.file_view = false;
                        self.draft_target = Some(self.active.clone());
                        self.multiline = true;
                    }
                }
                ScrollArea::vertical().show(ui, |ui| {
                    ui.add(e::Label::new(&self.reply).selectable(true));
                });
            });
    }
}
impl eframe::App for App {
    fn raw_input_hook(&mut self, ctx: &Context, raw: &mut e::RawInput) {
        self.terminal_keys(ctx, raw);
    }

    fn clear_color(&self, visuals: &e::Visuals) -> [f32; 4] {
        visuals.panel_fill.to_normalized_gamma_f32()
    }
    fn update(&mut self, ctx: &Context, _: &mut eframe::Frame) {
        ctx.request_repaint_after(std::time::Duration::from_millis(40));
        for _ in 0..128 {
            let Some(msg) = self.io.poll() else { break };
            self.handle(msg, ctx)
        }
        if !self.ready {
            self.login_screen(ctx);
            return;
        }
        self.shortcuts(ctx);
        self.top(ctx);
        self.statusbar(ctx);
        if self.sidebar && !self.focus {
            self.sidebar(ctx)
        }
        if self.ai && !self.focus {
            self.ai_panel(ctx)
        }
        self.tabs_bar(ctx);
        self.strips(ctx);
        let modal = !self.prompts.is_empty() || !self.dialog.is_empty() || !self.alert.is_empty();
        e::CentralPanel::default()
            .frame(Frame::new().fill(ctx.style().visuals.panel_fill))
            .show(ctx, |ui| {
                if self.file_view {
                    self.files(ui)
                } else if self.tabs.is_empty() {
                    self.welcome(ui)
                } else {
                    self.terminal(ui, !modal)
                }
            });
        self.dialogs(ctx)
    }
}
