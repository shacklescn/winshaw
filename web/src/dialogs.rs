use super::*;

#[derive(Default)]
pub(super) struct Credential {
    id: String,
    value: String,
    reveal: bool,
}

impl Credential {
    fn show(&mut self, ctx: &Context, p: &V) -> Option<bool> {
        let id = t(&p["id"]);
        let new_prompt = self.id != id;
        if new_prompt {
            *self = Self {
                id: id.to_string(),
                ..Default::default()
            };
        }
        let d = &p["dialog"];
        let (title, label, hint, submit) = match t(&d["kind"]) {
            "key" => ("解锁 SSH 私钥", "私钥口令", "请输入私钥口令", "解锁"),
            "interactive" => ("SSH 交互认证", "验证信息", "请输入验证信息", "继续"),
            _ => ("SSH 身份验证", "登录密码", "请输入登录密码", "连接"),
        };
        let mut result = None;
        let w = (ctx.screen_rect().width() - 48.).clamp(280., 424.);
        let modal = e::Modal::new(e::Id::new(("credential", id)))
            .frame(
                Frame::window(&ctx.style())
                    .inner_margin(0)
                    .corner_radius(13.),
            )
            .show(ctx, |ui| {
                ui.set_width(w);
                let ink = ui.visuals().text_color();
                let dim = muted(ui);
                let header = bar(ui, 80.);
                let icon = xy(header.min, 22., 22., 40., 40.);
                ui.painter()
                    .rect_filled(icon, 11., ui.visuals().selection.bg_fill);
                text(
                    ui,
                    icon.center(),
                    e::Align2::CENTER_CENTER,
                    if d["kind"] == "key" {
                        ic::KEY
                    } else {
                        ic::LOCK_KEY
                    },
                    23.,
                    tint(ui),
                );
                text(
                    ui,
                    header.min + vec2(75., 30.),
                    e::Align2::LEFT_CENTER,
                    title,
                    16.,
                    ink,
                );
                let account = t(&d["message"]);
                let name = t(&d["title"]);
                let subtitle = if name.is_empty() {
                    account.to_owned()
                } else {
                    format!("{name}  ·  {account}")
                };
                let subtitle_rect = xy(header.min, 75., 40., w - 96., 23.);
                ui.scope_builder(
                    e::UiBuilder::new()
                        .max_rect(subtitle_rect)
                        .layout(e::Layout::left_to_right(Align::Center)),
                    |ui| {
                        ui.add(e::Label::new(R::new(&subtitle).size(12.5).color(dim)).truncate())
                            .on_hover_text(subtitle);
                    },
                );
                ui.advance_cursor_after_rect(header);
                if d["kind"] == "interactive" && !t(&d["detail"]).trim().is_empty() {
                    Frame::new()
                        .inner_margin(e::Margin::symmetric(22, 5))
                        .show(ui, |ui| {
                            ui.set_width(w - 44.);
                            ScrollArea::vertical().max_height(96.).show(ui, |ui| {
                                ui.label(R::new(t(&d["detail"]).trim()).size(13.).color(dim));
                            });
                        });
                }
                let row = bar(ui, 94.);
                text(
                    ui,
                    row.min + vec2(22., 12.),
                    e::Align2::LEFT_CENTER,
                    label,
                    13.,
                    ink,
                );
                let frame = xy(row.min, 22., 28., w - 44., 38.);
                let editor_id = ui.id().with(("secret", id));
                let focused = ui.memory(|m| m.has_focus(editor_id)) || new_prompt;
                if focused {
                    ui.painter()
                        .rect_filled(frame.expand(3.), 9., tint(ui).gamma_multiply(0.14));
                }
                outline(
                    ui,
                    frame,
                    ui.visuals().extreme_bg_color,
                    if focused { tint(ui) } else { edge(ui) },
                );
                let r = ui.place(
                    xy(frame.min, 11., 1., frame.width() - 51., 36.),
                    TextEdit::singleline(&mut self.value)
                        .id(editor_id)
                        .password(!self.reveal)
                        .frame(false)
                        .vertical_align(Align::Center)
                        .min_size(vec2(0., 36.))
                        .margin(vec2(0., 0.))
                        .font(e::FontId::proportional(14.))
                        .hint_text(R::new(hint).size(13.).color(dim.gamma_multiply(0.8)))
                        .desired_width(f32::INFINITY),
                );
                if new_prompt {
                    r.request_focus();
                }
                let eye =
                    e::Rect::from_center_size(frame.right_center() - vec2(20., 0.), vec2(30., 30.));
                if control(
                    ui,
                    eye,
                    if self.reveal { ic::EYE_SLASH } else { ic::EYE },
                    if self.reveal {
                        "隐藏输入"
                    } else {
                        "显示输入"
                    },
                    Style::Tool,
                    18.,
                )
                .clicked()
                {
                    self.reveal = !self.reveal;
                    r.request_focus();
                }
                let foot = bar(ui, 65.);
                ui.painter().rect_filled(
                    foot,
                    e::CornerRadius {
                        nw: 0,
                        ne: 0,
                        sw: 13,
                        se: 13,
                    },
                    chrome(ui.visuals().dark_mode),
                );
                rule(ui, foot.top(), foot.left(), w);
                text(
                    ui,
                    foot.left_center() + vec2(22., 0.),
                    e::Align2::LEFT_CENTER,
                    ic::SHIELD_CHECK,
                    15.,
                    dim,
                );
                text(
                    ui,
                    foot.left_center() + vec2(42., 0.),
                    e::Align2::LEFT_CENTER,
                    "仅本次使用",
                    12.,
                    dim,
                );
                if control(
                    ui,
                    xy(foot.min, w - 176., 15., 67., 34.),
                    "取消",
                    "Esc",
                    Style::Outline,
                    13.,
                )
                .clicked()
                {
                    result = Some(false);
                }
                if ui
                    .place(
                        xy(foot.min, w - 100., 15., 78., 34.),
                        Button::new(R::new(submit).color(Color::WHITE).size(13.5))
                            .fill(BLUE)
                            .stroke(Stroke::NONE)
                            .corner_radius(7.),
                    )
                    .clicked()
                    || (!new_prompt
                        && (r.has_focus() || r.lost_focus())
                        && ui.input(|i| i.key_pressed(e::Key::Enter)))
                {
                    result = Some(true);
                }
            });
        if modal.should_close()
            || ctx.input_mut(|i| i.consume_key(e::Modifiers::COMMAND, e::Key::W))
        {
            return Some(false);
        }
        result
    }
}

// Informational alerts and confirmations share the credential sheet's layout.
// Only a deliberate press of the affirmative button can grant trust.
fn notice(ctx: &Context, prompt: Option<&V>, message: &str) -> Option<bool> {
    let d = prompt.map(|v| &v["dialog"]).unwrap_or(&V::Null);
    let confirm = prompt.is_some();
    let warning = d["type"] == "warning";
    let width = (ctx.screen_rect().width() - 48.).clamp(280., if confirm { 492. } else { 424. });
    let title = d["title"].as_str().unwrap_or("winshaw 提示");
    let ok = d["buttons"][1].as_str().unwrap_or(if d["upload"] == true {
        "选择文件"
    } else if confirm {
        "确定"
    } else {
        "知道了"
    });
    let cancel = d["buttons"][0].as_str().unwrap_or("取消");
    let detail = t(&d["detail"]);
    let id = e::Id::new(("notice", prompt.map(|p| t(&p["id"]))));
    let mut result = None;
    let m = e::Modal::new(id)
        .frame(
            Frame::window(&ctx.style())
                .inner_margin(0)
                .corner_radius(13.),
        )
        .show(ctx, |ui| {
            ui.set_width(width);
            let dim = muted(ui);
            let head = bar(ui, 73.);
            let tile = xy(head.min, 22., 20., 38., 38.);
            let accent = if warning {
                Color::from_rgb(217, 115, 32)
            } else {
                tint(ui)
            };
            let icon = if warning {
                ic::SHIELD_WARNING
            } else if !detail.is_empty() {
                ic::SHIELD_CHECK
            } else {
                ic::INFO
            };
            ui.painter()
                .rect_filled(tile, 10., accent.gamma_multiply(0.12));
            text(
                ui,
                tile.center(),
                e::Align2::CENTER_CENTER,
                icon,
                22.,
                accent,
            );
            text(
                ui,
                head.min + vec2(73., 39.),
                e::Align2::LEFT_CENTER,
                title,
                16.,
                ui.visuals().text_color(),
            );
            Frame::new()
                .inner_margin(e::Margin {
                    left: 22,
                    right: 22,
                    top: 0,
                    bottom: 22,
                })
                .show(ui, |ui| {
                    ui.set_width(width - 44.);
                    ScrollArea::vertical()
                        .max_height((ctx.screen_rect().height() - 210.).clamp(78., 340.))
                        .auto_shrink([false, true])
                        .show(ui, |ui| {
                            ui.add(
                                e::Label::new(R::new(message).size(14.))
                                    .wrap()
                                    .selectable(true),
                            );
                            if !detail.is_empty() {
                                ui.add_space(13.);
                                Frame::new()
                                    .inner_margin(12)
                                    .corner_radius(7.)
                                    .fill(chrome(ui.visuals().dark_mode))
                                    .show(ui, |ui| {
                                        ui.set_width(width - 68.);
                                        ui.add(
                                            e::Label::new(R::new(detail).color(dim).size(13.))
                                                .wrap()
                                                .selectable(true),
                                        );
                                    });
                            }
                        });
                });
            let foot = bar(ui, 64.);
            ui.painter().rect_filled(
                foot,
                e::CornerRadius {
                    sw: 13,
                    se: 13,
                    nw: 0,
                    ne: 0,
                },
                chrome(ui.visuals().dark_mode),
            );
            rule(ui, foot.top(), foot.left(), width);
            let w = if ok.chars().count() > 6 {
                136.
            } else if ok.chars().count() > 4 {
                106.
            } else {
                80.
            };
            let x = width - w - 22.;
            if confirm
                && control(
                    ui,
                    xy(foot.min, x - 96., 15., 86., 34.),
                    cancel,
                    "Esc",
                    Style::Outline,
                    13.,
                )
                .clicked()
            {
                result = Some(false);
            }
            if ui
                .place(
                    xy(foot.min, x, 15., w, 34.),
                    Button::new(R::new(ok).color(Color::WHITE).size(13.5))
                        .stroke(Stroke::NONE)
                        .fill(BLUE)
                        .corner_radius(7.),
                )
                .clicked()
            {
                result = Some(true);
            }
        });
    if m.should_close()
        || ctx.input_mut(|i| i.consume_key(e::Modifiers::COMMAND, e::Key::W))
        || (!confirm && ctx.input_mut(|i| i.consume_key(e::Modifiers::NONE, e::Key::Enter)))
    {
        return Some(false);
    }
    result
}

fn line(ui: &mut Ui, s: &mut V, k: &str, title: &str, private: bool) {
    ui.label(title);
    let mut value = t(&s[k]).to_owned();
    let r = ui.add(
        TextEdit::singleline(&mut value)
            .desired_width(f32::INFINITY)
            .min_size(vec2(0., 34.))
            .vertical_align(Align::Center)
            .margin(vec2(10., 5.))
            .password(private),
    );
    if r.changed() {
        s[k] = value.into()
    }
}
fn choices(ui: &mut Ui, val: &mut V, k: &str, options: &[(&str, &str)]) {
    ui.horizontal_wrapped(|ui| {
        for &(id, name) in options {
            ui.selectable_value(&mut val[k], json!(id), name);
        }
    });
}
fn select(ui: &mut Ui, set: &mut HashSet<String>, id: &str, name: &str) -> Option<bool> {
    let mut on = set.contains(id);
    if ui.checkbox(&mut on, name).changed() {
        if on {
            set.insert(id.into());
        } else {
            set.remove(id);
        }
        Some(on)
    } else {
        None
    }
}
impl App {
    pub(super) fn picked(&mut self, mut v: V) {
        let f = &v["files"][0];
        if matches!(t(&v["kind"]), "send" | "receive") {
            if let Some(prompt) = self.prompts.pop_front() {
                self.send(json!({"op":"answer","id":prompt["id"],"ok":!f.is_null(),"directory":f["path"],"files":v["files"]}))
            }
            return;
        }
        if f.is_null() {
            return;
        }
        match t(&v["kind"]) {
            "key" | "import" => {
                let content = B64
                    .decode(t(&f["data"]))
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok());
                let Some(s) = content else {
                    self.alert = "仅支持 UTF-8 文本".into();
                    return;
                };
                if v["kind"] == "key" {
                    self.form["privateKey"] = s.into();
                    self.form["name"] = f["name"].clone()
                } else {
                    self.form["text"] = s.into()
                }
            }
            "path" => {
                self.form["privateKeyPath"] = f["path"].clone();
                self.form["savedKeyId"] = "".into()
            }
            "dir" => {
                self.panes[0].path = t(&f["path"]).to_string();
                self.refresh(0)
            }
            "upload" | "folder" => self.dropped(v["files"].take()),
            _ => {}
        }
    }
    pub(super) fn dialogs(&mut self, ctx: &Context) {
        if let Some(p) = self.prompts.front().cloned() {
            let d = &p["dialog"];
            if d["password"] == true {
                if let Some(ok) = self.credential.show(ctx, &p) {
                    let mut msg = json!({"op":"answer","id":p["id"],"ok":ok});
                    if ok {
                        msg["value"] = std::mem::take(&mut self.credential.value).into();
                    }
                    self.credential = Default::default();
                    self.prompts.pop_front();
                    self.send(msg)
                }
                return;
            }
            let result = notice(ctx, Some(&p), t(&d["message"]));
            if let Some(ok) = result {
                if ok && d["upload"] == true {
                    self.io.pick("send")
                } else if ok && d["upload"] == false && !self.web {
                    self.io.pick("receive")
                } else {
                    self.send(json!({"op":"answer","id":p["id"],"ok":ok}));
                    self.prompts.pop_front();
                }
            }
            return;
        }
        if self.dialog.is_empty() {
            if !self.alert.is_empty() && notice(ctx, None, &self.alert).is_some() {
                self.alert.clear();
            }
            return;
        }
        let name = self.dialog.clone();
        let mut cancel = false;
        let session = matches!(name.as_str(), "新建会话" | "编辑会话");
        let width = match name.as_str() {
            "编辑文件" => 820.,
            "新建会话" | "编辑会话" => 648.,
            "导出会话" => 470.,
            _ => 520.0_f32,
        }
        .min(ctx.screen_rect().width() - 48.);
        let m = e::Modal::new(e::Id::new(("dialog", &name)))
            .frame(
                Frame::window(&ctx.style())
                    .inner_margin(0)
                    .corner_radius(8.),
            )
            .show(ctx, |ui| {
                ui.set_width(width);
                ui.spacing_mut().item_spacing = vec2(0., 0.);
                let (head, _) = ui.allocate_exact_size(vec2(width, 49.), e::Sense::hover());
                ui.painter().text(
                    head.left_center() + vec2(20., 0.),
                    e::Align2::LEFT_CENTER,
                    match name.as_str() {
                        "新建会话" => "新建 SSH 会话",
                        "编辑会话" => "编辑 SSH 会话",
                        _ => &name,
                    },
                    e::FontId::proportional(15.),
                    ui.visuals().text_color(),
                );
                ui.painter().hline(
                    head.x_range(),
                    head.bottom() - 1.,
                    Stroke::new(1., edge(ui)),
                );
                if control(
                    ui,
                    e::Rect::from_center_size(head.right_center() - vec2(25., 0.), vec2(32., 32.)),
                    ic::X,
                    "关闭",
                    Style::Tool,
                    17.,
                )
                .clicked()
                {
                    cancel = true
                }
                ScrollArea::vertical()
                    .max_height(ctx.screen_rect().height() - 166.)
                    .auto_shrink([false, true])
                    .show(ui, |ui| {
                        Frame::new().inner_margin(20).show(ui, |ui| {
                            ui.set_width(width - 40.);
                            ui.spacing_mut().item_spacing = vec2(9., 8.);
                            ui.spacing_mut().interact_size.y = 23.;
                            self.body(ui, &name);
                            if !self.alert.is_empty() {
                                ui.colored_label(Color::from_rgb(214, 73, 65), &self.alert);
                            }
                        });
                    });
                if !matches!(
                    name.as_str(),
                    "SSH 密钥" | "主机指纹" | "关于 winshaw 与快捷键"
                ) {
                    let (foot, _) = ui.allocate_exact_size(vec2(width, 60.), e::Sense::hover());
                    ui.painter().rect_filled(
                        foot,
                        e::CornerRadius {
                            sw: 8,
                            se: 8,
                            nw: 0,
                            ne: 0,
                        },
                        chrome(ui.visuals().dark_mode),
                    );
                    ui.painter()
                        .hline(foot.x_range(), foot.top(), Stroke::new(1., edge(ui)));
                    if control(
                        ui,
                        xy(foot.min, 20., 13., 55., 34.),
                        "取消",
                        "",
                        Style::Outline,
                        13.5,
                    )
                    .clicked()
                    {
                        cancel = true
                    }
                    if self.saving {
                        ui.place(xy(foot.min, width - 50., 14., 30., 30.), e::Spinner::new());
                    } else {
                        if session
                            && control(
                                ui,
                                xy(foot.min, width - 202., 13., 80., 34.),
                                "保存会话",
                                "",
                                Style::Outline,
                                13.5,
                            )
                            .clicked()
                        {
                            self.save_connect = false;
                            self.submit(&name)
                        }
                        let label = match name.as_str() {
                            "导出会话" => "导出…",
                            "导入会话" | "导入密钥" => "导入",
                            "确认操作" if self.form["op"] == "remove" => "永久删除",
                            "确认操作" => "确定",
                            "传输确认" => "开始传输",
                            "新建会话" | "编辑会话" => "保存并连接",
                            _ => "保存",
                        };
                        let button = Button::new(R::new(label).color(Color::WHITE).size(13.5))
                            .fill(if label == "永久删除" {
                                Color::from_rgb(208, 58, 51)
                            } else {
                                BLUE
                            })
                            .corner_radius(6.);
                        if ui
                            .place(xy(foot.min, width - 114., 13., 94., 34.), button)
                            .clicked()
                        {
                            self.save_connect = session;
                            self.submit(&name)
                        }
                    }
                }
            });
        if cancel
            || m.should_close()
            || ctx.input_mut(|i| i.consume_key(e::Modifiers::COMMAND, e::Key::W))
        {
            self.dismiss()
        }
    }
    fn body(&mut self, ui: &mut Ui, name: &str) {
        match name {
            "新建会话" | "编辑会话" => self.session_form(ui),
            "关于 winshaw 与快捷键" => {
                ui.heading("winshaw");
                ui.label(format!(
                    "SSH 终端与 SFTP 文件工作区  ·  {}",
                    env!("CARGO_PKG_VERSION")
                ));
                ui.separator();
                e::Grid::new("hotkeys")
                    .num_columns(2)
                    .spacing(vec2(35., 10.))
                    .show(ui, |ui| {
                        for (n, k) in [
                            ("新建会话", "⌘ N"),
                            ("新建本地终端", "⌘ T"),
                            ("关闭当前标签或对话框", "⌘ W"),
                            ("查找会话", "⌘ K"),
                            ("切换终端或文件区", "⌘ 1 / ⌘ 2"),
                            ("搜索终端", "⌘ F"),
                            ("调整终端字号", "⌘ + / ⌘ −  或  ⌃ 滚轮"),
                            ("终端设置", "⌘ ,"),
                        ] {
                            ui.label(n);
                            ui.colored_label(muted(ui), k);
                            ui.end_row();
                        }
                    });
            }
            "新建分组" => field(ui, &mut self.form, "name", "分组名称", false),
            "重命名分组" | "重命名密钥" => {
                field(ui, &mut self.form, "next", "新名称", false)
            }
            "确认操作" => {
                let op = match t(&self.form["op"]) {
                    "deleteGroup" => "移除分组，保留会话",
                    "forgetHost" => "忘记指纹",
                    "exportKey" => "导出原始私钥，未加密的私钥仍为明文",
                    "remove" => "永久删除文件或目录及其内容",
                    "deleteSession" => "删除会话",
                    _ => "删除密钥",
                };
                ui.label(op);
                ui.strong(t(&self.form["name"]));
                if self.form["op"] == "remove" {
                    let location = if self.form["side"] == "remote" {
                        format!("远端 · {}", self.title())
                    } else if self.web {
                        "容器".into()
                    } else {
                        "此 Mac".into()
                    };
                    ui.label(
                        R::new(format!("{location}   {}", t(&self.form["path"])))
                            .color(muted(ui))
                            .size(12.),
                    );
                    ui.label(
                        R::new("操作无法撤销。可在传输队列中停止后续删除。")
                            .color(Color::from_rgb(220, 76, 68))
                            .size(12.),
                    );
                }
            }
            "导入会话" => {
                choices(
                    ui,
                    &mut self.form,
                    "format",
                    &[("json", "Winshaw JSON"), ("openssh", "OpenSSH config")],
                );
                if ui.button("选择文件…").clicked() {
                    self.io.pick("import")
                }
                multi(ui, &mut self.form, "text", 9, "也可以直接粘贴会话配置");
                ui.small("导入会重新分配会话 ID，保存过的密钥需要重新关联。");
            }
            "导出会话" => {
                let sessions = list(&self.state()["sessions"]).to_vec();
                let groups = list(&self.state()["groups"]).to_vec();
                ui.horizontal(|ui| {
                    ui.label(R::new("选择要导出的分组或会话").color(muted(ui)));
                    ui.with_layout(e::Layout::right_to_left(Align::Center), |ui| {
                        if ui.link("清空").clicked() {
                            self.chosen.clear()
                        }
                        if ui.link("全选").clicked() {
                            for g in &groups {
                                self.chosen.insert(format!("g:{}", t(g)));
                            }
                            for s in &sessions {
                                self.chosen.insert(t(&s["id"]).into());
                            }
                        }
                    });
                });
                Frame::new()
                    .corner_radius(6.)
                    .stroke(Stroke::new(1., edge(ui)))
                    .inner_margin(1)
                    .show(ui, |ui| {
                        ScrollArea::vertical()
                            .id_salt("export-list")
                            .max_height(332.)
                            .auto_shrink([false, true])
                            .show(ui, |ui| {
                                ui.spacing_mut().item_spacing.y = 0.;
                                for g in groups.iter().chain(std::iter::once(&V::Null)) {
                                    let group = t(g);
                                    let rows: Vec<_> =
                                        sessions.iter().filter(|s| s["group"] == group).collect();
                                    if group.is_empty() && rows.is_empty() {
                                        continue;
                                    }
                                    let id = format!("g:{group}");
                                    let count = rows
                                        .iter()
                                        .filter(|s| self.chosen.contains(t(&s["id"])))
                                        .count();
                                    let (r, _) = ui.allocate_exact_size(
                                        vec2(ui.available_width(), 36.),
                                        e::Sense::hover(),
                                    );
                                    ui.painter()
                                        .rect_filled(r, 0., chrome(ui.visuals().dark_mode));
                                    let folded = self.form["fold"][&id] == true;
                                    if control(
                                        ui,
                                        xy(r.min, 3., 5., 23., 26.),
                                        if folded {
                                            ic::CARET_RIGHT
                                        } else {
                                            ic::CARET_DOWN
                                        },
                                        "展开或折叠",
                                        Style::Tool,
                                        12.,
                                    )
                                    .clicked()
                                    {
                                        self.form["fold"][&id] = (!folded).into()
                                    }
                                    let mut all = if rows.is_empty() {
                                        self.chosen.contains(&id)
                                    } else {
                                        count == rows.len()
                                    };
                                    let label = if group.is_empty() {
                                        "未分组（默认）"
                                    } else {
                                        group
                                    };
                                    let checkbox = e::Checkbox::new(
                                        &mut all,
                                        format!("{}  {label}", ic::FOLDER),
                                    )
                                    .indeterminate(count > 0 && count < rows.len());
                                    if ui
                                        .place(xy(r.min, 28., 4., r.width() - 98., 28.), checkbox)
                                        .changed()
                                    {
                                        if all {
                                            self.chosen.insert(id.clone());
                                        } else {
                                            self.chosen.remove(&id);
                                        }
                                        for session in &rows {
                                            let sid = t(&session["id"]);
                                            if all {
                                                self.chosen.insert(sid.into());
                                            } else {
                                                self.chosen.remove(sid);
                                            }
                                        }
                                    }
                                    let summary = if rows.is_empty() {
                                        "空组".into()
                                    } else {
                                        format!("{count}/{}", rows.len())
                                    };
                                    text(
                                        ui,
                                        r.right_center() - vec2(12., 0.),
                                        e::Align2::RIGHT_CENTER,
                                        &summary,
                                        12.,
                                        muted(ui),
                                    );
                                    if !folded {
                                        for s in rows {
                                            ui.horizontal(|ui| {
                                                ui.add_space(39.);
                                                ui.set_height(32.);
                                                if select(
                                                    ui,
                                                    &mut self.chosen,
                                                    t(&s["id"]),
                                                    t(&s["name"]),
                                                ) == Some(false)
                                                {
                                                    self.chosen.remove(&id);
                                                }
                                                ui.with_layout(
                                                    e::Layout::right_to_left(Align::Center),
                                                    |ui| {
                                                        ui.add_space(8.);
                                                        ui.add(
                                                            e::Label::new(
                                                                R::new(format!(
                                                                    "{}@{}:{}",
                                                                    t(&s["username"]),
                                                                    t(&s["host"]),
                                                                    s["port"]
                                                                ))
                                                                .color(muted(ui))
                                                                .size(11.5),
                                                            )
                                                            .truncate(),
                                                        );
                                                    },
                                                );
                                            });
                                        }
                                    }
                                }
                            });
                    });
                let num = sessions
                    .iter()
                    .filter(|s| self.chosen.contains(t(&s["id"])))
                    .count();
                ui.label(
                    R::new(format!("已选 {num} 个会话 · 不含密码和私钥内容"))
                        .size(12.)
                        .color(muted(ui)),
                );
                if sessions.iter().any(|s| {
                    self.chosen.contains(t(&s["id"]))
                        && s["jumpSessionId"].is_string()
                        && !self.chosen.contains(t(&s["jumpSessionId"]))
                }) {
                    toggle(ui, &mut self.form, "omit", "忽略未选择的跳板关联");
                }
            }
            "SSH 密钥" => {
                if primary(ui, "导入密钥") {
                    self.open("导入密钥", json!({}))
                }
                for k in list(&self.data["keys"]).to_vec() {
                    ui.separator();
                    ui.strong(format!("{}    {}", t(&k["name"]), t(&k["algorithm"])));
                    ui.monospace(t(&k["fingerprint"]));
                    ui.horizontal(|ui| {
                        if ui.button("重命名").clicked() {
                            self.open("重命名密钥", json!({"id":k["id"],"next":k["name"]}))
                        }
                        for (label, op) in [("导出原始私钥", "exportKey"), ("删除", "deleteKey")]
                        {
                            if ui.button(label).clicked() {
                                self.open(
                                    "确认操作",
                                    json!({"op":op,"id":k["id"],"name":k["name"]}),
                                )
                            }
                        }
                    });
                }
            }
            "导入密钥" => {
                if ui.button("从文件导入…").clicked() {
                    self.io.pick("key")
                }
                field(ui, &mut self.form, "name", "密钥名称", false);
                multi(
                    ui,
                    &mut self.form,
                    "privateKey",
                    6,
                    "粘贴 OpenSSH / PEM 格式私钥",
                );
                field(ui, &mut self.form, "passphrase", "私钥口令", true);
                toggle(ui, &mut self.form, "remember", "加密保存私钥口令");
            }
            "主机指纹" => {
                if let Some(hosts) = self.data["hosts"].as_object().cloned() {
                    for (host, fp) in hosts {
                        ui.horizontal(|ui| {
                            ui.strong(&host);
                            if ui.button("忘记").clicked() {
                                self.open(
                                    "确认操作",
                                    json!({"op":"forgetHost","key":host,"name":host}),
                                )
                            }
                        });
                        ui.monospace(t(&fp));
                        ui.separator();
                    }
                }
            }
            "偏好设置" => {
                choices(
                    ui,
                    &mut self.form,
                    "theme",
                    &[("light", "浅色"), ("dark", "深色")],
                );
                ui.horizontal(|ui| {
                    ui.label("字号   10–28 px");
                    number(ui, &mut self.form, "fontSize", 10, 28);
                });
                toggle(ui, &mut self.form, "showHidden", "显示隐藏文件");
                toggle(
                    ui,
                    &mut self.form,
                    "terminalWheelSendsArrows",
                    "仅备用屏幕用滚轮发送方向键",
                );
                field(ui, &mut self.form, "localPath", "本地目录", false);
                ui.small("⌘T 新终端     ⌘W 关闭标签     ⌘+ / ⌘− 调整字号     ⌘0 恢复");
            }
            "AI 服务" => {
                choices(
                    ui,
                    &mut self.form,
                    "provider",
                    &[("ollama", "Ollama"), ("compatible", "OpenAI 兼容接口")],
                );
                field(ui, &mut self.form, "baseUrl", "接口地址", false);
                ui.small("包含 /v1 的服务地址，仅支持 HTTPS 或本机 HTTP");
                field(ui, &mut self.form, "model", "模型", false);
                field(ui, &mut self.form, "apiKey", "API 密钥", true);
                toggle(ui, &mut self.form, "clear", "移除已保存的密钥");
            }
            "快捷命令" => {
                let mut send = None;
                let mut del = None;
                let items = self.form["items"].as_array_mut().unwrap();
                for (i, s) in items.iter_mut().enumerate() {
                    ui.push_id(i, |ui| {
                        field(ui, s, "name", "名称", false);
                        field(ui, s, "command", "命令", false);
                        ui.horizontal(|ui| {
                            if ui.button("填入终端").clicked() {
                                send = Some(t(&s["command"]).to_string())
                            }
                            if btn(ui, ic::TRASH, "移除") {
                                del = Some(i)
                            }
                        });
                        ui.separator();
                    });
                }
                if let Some(i) = del {
                    items.remove(i);
                }
                if ui.button("添加命令").clicked() {
                    items.push(json!({}))
                }
                if let Some(cmd) = send {
                    self.input(&cmd);
                    self.dismiss()
                }
            }
            "新建文件夹" | "重命名" => field(ui, &mut self.form, "name", "名称", false),
            "修改权限" => field(ui, &mut self.form, "octal", "八进制权限", false),
            "编辑文件" => {
                ui.label(t(&self.form["location"]["path"]));
                multi(ui, &mut self.form, "content", 21, "文本内容")
            }
            "传输确认" => {
                ui.label(format!(
                    "{} 项  →  {}",
                    list(&self.form["items"]).len(),
                    t(&self.form["dest"])
                ));
                for item in list(&self.form["items"]) {
                    ui.small(t(&item["path"]));
                }
                ui.horizontal(|ui| {
                    ui.label("同名文件");
                    for (v, n) in [
                        ("skip", "跳过"),
                        ("rename", "重命名"),
                        ("overwrite", "覆盖"),
                    ] {
                        ui.selectable_value(&mut self.conflict, v.into(), n);
                    }
                });
            }
            _ => {}
        }
    }
    fn session_form(&mut self, ui: &mut Ui) {
        let sessions = list(&self.state()["sessions"]).to_vec();
        let groups = list(&self.state()["groups"]).to_vec();
        let keys = list(&self.data["keys"]);
        let s = &mut self.form;
        let dim = muted(ui);
        ui.spacing_mut().item_spacing = vec2(16., 6.);
        let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 43.), e::Sense::hover());
        let badge = xy(r.min, 0., 4., 35., 35.);
        ui.painter()
            .rect_filled(badge, 7., ui.visuals().selection.bg_fill);
        ui.painter().text(
            badge.center(),
            e::Align2::CENTER_CENTER,
            ic::SHIELD_CHECK,
            e::FontId::proportional(21.),
            tint(ui),
        );
        ui.painter().text(
            r.min + vec2(46., 9.),
            e::Align2::LEFT_CENTER,
            "SSH 连接设置",
            e::FontId::proportional(14.),
            ui.visuals().text_color(),
        );
        ui.painter().text(
            r.min + vec2(46., 34.),
            e::Align2::LEFT_CENTER,
            "首次连接时核对服务器 SHA256 指纹。",
            e::FontId::proportional(11.7),
            dim,
        );
        ui.add_space(10.);
        ui.columns(2, |cols| {
            line(&mut cols[0], s, "name", "会话名称", false);
            let ui = &mut cols[1];
            ui.label("分组");
            let g = t(&s["group"]).to_string();
            let typing = s["typing"] == true;
            if typing {
                let mut val = g;
                if ui
                    .add(
                        TextEdit::singleline(&mut val)
                            .desired_width(f32::INFINITY)
                            .min_size(vec2(0., 34.))
                            .vertical_align(Align::Center)
                            .margin(vec2(10., 4.))
                            .hint_text("输入新分组名称"),
                    )
                    .changed()
                {
                    s["group"] = val.into()
                }
            } else {
                ui.spacing_mut().interact_size.y = 34.;
                e::ComboBox::from_id_salt("groups")
                    .width(ui.available_width())
                    .height(240.)
                    .selected_text(if g.is_empty() {
                        "未分组（默认）"
                    } else {
                        &g
                    })
                    .show_ui(ui, |ui| {
                        ui.spacing_mut().item_spacing.y = 2.;
                        ui.selectable_value(&mut s["group"], json!(""), "未分组（默认）");
                        for group in groups {
                            ui.selectable_value(&mut s["group"], group.clone(), t(&group));
                        }
                    });
            }
            if ui
                .link(
                    R::new(if typing {
                        "从已有分组选择"
                    } else {
                        "＋ 新建分组"
                    })
                    .size(12.),
                )
                .clicked()
            {
                s["typing"] = (!typing).into();
                s["group"] = "".into()
            }
        });
        ui.add_space(6.);
        ui.columns(2, |cols| {
            line(&mut cols[0], s, "host", "主机地址", false);
            let ui = &mut cols[1];
            ui.label("端口");
            let mut port = s["port"].as_u64().unwrap_or_default() as u16;
            if ui
                .add_sized(
                    vec2(ui.available_width(), 34.),
                    e::DragValue::new(&mut port).range(1..=65535),
                )
                .changed()
            {
                s["port"] = port.into()
            }
        });
        ui.add_space(9.);
        ui.columns(2, |cols| {
            line(&mut cols[0], s, "username", "用户名", false);
            let ui = &mut cols[1];
            ui.label("认证方式");
            ui.spacing_mut().interact_size.y = 34.;
            let current = match t(&s["auth"]) {
                "key" => "SSH Key",
                "agent" => "SSH Agent",
                _ => "密码",
            };
            e::ComboBox::from_id_salt("auth")
                .width(ui.available_width())
                .selected_text(current)
                .show_ui(ui, |ui| {
                    for (k, name) in [
                        ("password", "密码"),
                        ("key", "SSH Key"),
                        ("agent", "SSH Agent"),
                    ] {
                        if ui
                            .selectable_value(&mut s["auth"], json!(k), name)
                            .changed()
                        {
                            s["secret"] = V::Null
                        }
                    }
                });
        });
        ui.add_space(9.);
        if s["auth"] == "key" {
            let label = keys
                .iter()
                .find(|v| v["id"] == s["savedKeyId"])
                .map(|k| t(&k["name"]))
                .unwrap_or("使用私钥路径");
            e::ComboBox::from_id_salt("key")
                .selected_text(label)
                .width(300.)
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut s["savedKeyId"], json!(""), "使用私钥路径");
                    for k in keys {
                        if ui
                            .selectable_value(&mut s["savedKeyId"], k["id"].clone(), t(&k["name"]))
                            .changed()
                        {
                            s["privateKeyPath"] = "".into()
                        }
                    }
                });
            if t(&s["savedKeyId"]).is_empty() {
                field(
                    ui,
                    s,
                    "privateKeyPath",
                    if self.web {
                        "容器内路径"
                    } else {
                        "私钥路径"
                    },
                    false,
                );
                if !self.web && ui.button("从本机查找…").clicked() {
                    self.io.pick("path")
                }
            }
        }
        if s["auth"] != "agent" {
            let pass = s["auth"] == "password";
            line(
                ui,
                s,
                "secret",
                if pass {
                    "密码（可选）"
                } else {
                    "私钥口令（可选）"
                },
                true,
            );
            if list(&self.data["stored"]).contains(&s["id"]) {
                toggle(ui, s, "clear", "移除已保存的凭据（留空默认保留）");
            } else {
                ui.label(
                    R::new("留空将在连接时询问。密码默认不保存。")
                        .size(11.8)
                        .color(dim),
                );
            }
            ui.add_space(4.);
            toggle(ui, s, "remember", "安全保存此凭据");
        }
        ui.add_space(7.);
        e::CollapsingHeader::new(R::new("高级连接设置").size(12.).color(dim)).show(ui,|ui|{
            toggle(ui,s,"favorite","收藏会话");
            ui.horizontal(|ui|{ui.label("保活间隔（秒）");number(ui,s,"keepalive",0,3600);});
            field(ui,s,"remotePath","远端目录",false);
            let label=sessions.iter().find(|v|v["id"]==s["jumpSessionId"]).map(|v|t(&v["name"])).unwrap_or("不使用跳板");
            e::ComboBox::from_id_salt("jump").selected_text(label).show_ui(ui,|ui|{
                ui.selectable_value(&mut s["jumpSessionId"],json!(""),"不使用跳板");
                for v in sessions{if v["id"]!=s["id"]{ui.selectable_value(&mut s["jumpSessionId"],v["id"].clone(),t(&v["name"]));}}
            });
            let mut remove=None;
            let tunnels=s["tunnels"].as_array_mut().unwrap();
            for (i,tunnel) in tunnels.iter_mut().enumerate(){
                ui.push_id(i,|ui|{
                    choices(ui,tunnel,"kind",&[("local","本地转发"),("remote","远端转发")]);
                    field(ui,tunnel,"targetHost","目标地址",false);
                    ui.horizontal(|ui|{ui.label("监听端口");number(ui,tunnel,"bindPort",1,65535);ui.label("目标端口");number(ui,tunnel,"targetPort",1,65535);if ui.button("移除").clicked(){remove=Some(i)}});
                });
            }
            if let Some(i)=remove{tunnels.remove(i);}
            if ui.button("添加端口转发").clicked(){tunnels.push(json!({"kind":"local","targetHost":"127.0.0.1","bindPort":8080,"targetPort":80}))}
        });
    }
    fn submit(&mut self, name: &str) {
        let mut a = self.form.clone();
        let mut key = false;
        let mut msg = match name {
            "新建会话" | "编辑会话" => {
                let entered = a["secret"].take();
                let secret = if a["remember"] == true {
                    entered
                } else {
                    V::Null
                };
                if a["auth"] != "key" {
                    a["privateKeyPath"] = "".into();
                    a["savedKeyId"] = "".into()
                }
                if t(&a["name"]).trim().is_empty() {
                    a["name"] = a["host"].clone()
                }
                json!({"op":"saveSession","input":a,"secret":secret,"clear":a["clear"]})
            }
            "新建分组" => json!({"op":"createGroup","name":a["name"]}),
            "重命名分组" => json!({"op":"renameGroup","name":a["name"],"next":a["next"]}),
            "偏好设置" => json!({"op":"saveSettings","input":a}),
            "AI 服务" => {
                a["op"] = "saveAi".into();
                a
            }
            "快捷命令" => json!({"op":"saveSnippets","input":a["items"]}),
            "重命名密钥" => {
                key = true;
                json!({"op":"renameKey","name":a["next"],"id":a["id"]})
            }
            "导入密钥" => {
                key = true;
                a["op"] = "addKey".into();
                a
            }
            "导入会话" => {
                a["op"] = "importSessions".into();
                a
            }
            "导出会话" => {
                let groups: Vec<_> = self
                    .chosen
                    .iter()
                    .filter_map(|s| s.strip_prefix("g:"))
                    .filter(|s| !s.is_empty())
                    .collect();
                let ids: Vec<_> = self
                    .chosen
                    .iter()
                    .filter(|s| !s.starts_with("g:"))
                    .collect();
                json!({"op":"exportSessions","selection":{"groups":groups,"sessionIds":ids,"omitUnselectedJumpLinks":a["omit"]==true}})
            }
            "确认操作" => {
                if a["op"] == "remove" {
                    self.dismiss();
                    self.send(a);
                    return;
                }
                if a["op"] == "exportKey" {
                    self.dismiss()
                }
                a
            }
            "新建文件夹" => {
                let name = t(&a["name"]);
                if name.is_empty() || name.contains('/') || matches!(name, "." | "..") {
                    self.alert = "文件夹名称无效".into();
                    return;
                }
                a["path"] = format!("{}/{}", t(&a["path"]).trim_end_matches('/'), name).into();
                a
            }
            "修改权限" => {
                let Ok(mode) = u32::from_str_radix(t(&a["octal"]), 8) else {
                    self.alert = "请输入八进制权限".into();
                    return;
                };
                a["mode"] = json!(mode);
                a
            }
            "重命名" => a,
            "编辑文件" => {
                json!({"op":"write","side":a["location"]["side"],"tab":a["location"]["connectionId"],"path":a["location"]["path"],"content":a["content"],"size":a["size"],"mtime":a["mtime"]})
            }
            "传输确认" => {
                for file in list(&a["items"]) {
                    self.send(json!({"op":"copy","tab":a["tab"],"side":a["side"],"path":file["path"],"dest":a["dest"],"conflict":self.conflict}))
                }
                self.dismiss();
                return;
            }
            _ => return,
        };
        msg["request"] = json!(if key { "key" } else { "form" });
        self.saving = true;
        self.alert.clear();
        self.send(msg)
    }
}
