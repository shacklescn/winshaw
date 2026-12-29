use super::*;
pub(super) struct Panel<'a> {
    pub name: &'a str,
    pub model: &'a str,
    pub busy: bool,
    pub blocked: bool,
    pub available: bool,
    pub id: &'a str,
}

pub(crate) fn spark(ui: &Ui, center: e::Pos2, radius: f32, color: Color) {
    let p = ui.painter();
    let point = |x, y| center + vec2(x, y) * radius;
    p.add(e::Shape::convex_polygon(
        vec![
            point(-0.27, -0.27),
            point(0.27, -0.27),
            point(0.27, 0.27),
            point(-0.27, 0.27),
        ],
        color,
        Stroke::NONE,
    ));
    for quarter in 0..4 {
        let rot = e::emath::Rot2::from_angle(std::f32::consts::FRAC_PI_2 * quarter as f32);
        let pt = |x, y| center + rot * vec2(x, y) * radius;
        p.add(e::Shape::convex_polygon(
            vec![pt(0., -0.35), pt(1., 0.), pt(0., 0.35)],
            color,
            Stroke::NONE,
        ));
    }
}

pub(crate) fn emblem(ui: &Ui, center: e::Pos2, scale: f32) {
    let pos = |x, y| center + vec2(x, y) * scale;
    let face = Rect::from_center_size(center, vec2(65., 52.) * scale);
    let radius = (13. * scale) as u8;
    let indigo = if ui.visuals().dark_mode {
        Color::from_rgb(170, 156, 255)
    } else {
        Color::from_rgb(96, 91, 226)
    };
    let blue = Color::from_rgb(44, 111, 238);
    let back = face.translate(vec2(-6., -5.) * scale);
    ui.painter()
        .rect_filled(back, radius, indigo.gamma_multiply(0.20));
    ui.painter()
        .add(depth::shadow(ui.visuals().dark_mode, 6, 15, 42).as_shape(face, radius));
    depth::gradient(
        ui,
        face,
        radius,
        Color::from_rgb(81, 148, 254),
        Color::from_rgb(56, 82, 208),
    );
    depth::rim(ui, face, radius, blue);
    let p = ui.painter();
    let stroke = Stroke::new(3.3 * scale, Color::WHITE);
    p.add(e::Shape::line(
        vec![pos(-17., -8.), pos(-8., 0.), pos(-17., 8.)],
        stroke,
    ));
    p.line_segment([pos(-3., 8.), pos(11., 8.)], stroke);
    let badge = pos(25., -20.);
    p.circle_filled(badge, 16. * scale, ui.visuals().panel_fill);
    spark(ui, badge, 13. * scale, indigo);
    spark(ui, pos(45., -6.), 5. * scale, blue);
    spark(ui, pos(-47., 9.), 6. * scale, blue);
    p.circle_filled(pos(39., 19.), 2.2 * scale, indigo.gamma_multiply(0.6));
}

fn child(ui: &mut Ui, r: Rect, id: &str) -> Ui {
    let mut child = ui.new_child(
        e::UiBuilder::new()
            .id_salt(id)
            .max_rect(r)
            .layout(e::Layout::top_down(Align::Min)),
    );
    child.set_clip_rect(r.intersect(ui.clip_rect()));
    child
}

fn starters(ui: &mut Ui, chat: &mut Chat) {
    let h = ui.available_height();
    let compact = h < 370.;
    let row_h = if compact { 49. } else { 58. };
    let hero = if compact {
        66.
    } else {
        (h - 4. * row_h - 48.).clamp(116., 192.)
    };
    let head = bar(ui, hero);
    let ink = ui.visuals().text_color();
    let dim = muted(ui);
    if compact {
        emblem(ui, head.left_center() + vec2(32., 0.), 0.54);
        title_text(
            ui,
            head.with_min_x(head.left() + 73.),
            "想在终端里做什么？",
            16.,
            ink,
        );
    } else {
        emblem(ui, head.center() - vec2(0., 16.), (hero / 160.).min(1.));
        text(
            ui,
            head.center() + vec2(0., hero * 0.28),
            Align2::CENTER_CENTER,
            "想在终端里做什么？",
            18.,
            ink,
        );
    }
    let label = bar(ui, 27.);
    single_line(ui, label, "常用任务", 12., dim, true);
    ui.add_space(4.);
    let card = Rect::from_min_size(ui.cursor().min, vec2(ui.available_width(), row_h * 4.));
    depth::card(ui, card, 13);
    for (i, mode) in Mode::TASKS.into_iter().enumerate() {
        let (_, title, icon, example) = mode.info();
        let (row, r) = ui.allocate_exact_size(vec2(ui.available_width(), row_h), Sense::click());
        let r = r.on_hover_cursor(e::CursorIcon::PointingHand);
        let c = [
            tint(ui),
            Color::from_rgb(121, 89, 213),
            Color::from_rgb(205, 107, 32),
            Color::from_rgb(3, 144, 135),
        ][i];
        let c = if ui.visuals().dark_mode {
            c.lerp_to_gamma(Color::WHITE, 0.32)
        } else {
            c
        };
        if r.hovered() || r.has_focus() {
            ui.painter()
                .rect_filled(row.shrink(3.), 9., ui.visuals().selection.bg_fill);
        }
        let tile = Rect::from_center_size(row.left_center() + vec2(29., 0.), vec2(32., 32.));
        ui.painter().rect_filled(
            tile,
            9.,
            ui.visuals()
                .window_fill
                .lerp_to_gamma(c, if ui.visuals().dark_mode { 0.19 } else { 0.105 }),
        );
        text(ui, tile.center(), Align2::CENTER_CENTER, icon, 18., c);
        let lines = row
            .shrink2(vec2(0., row_h * 0.5 - 20.))
            .with_min_x(row.left() + 56.)
            .with_max_x(row.right() - 27.);
        title_text(ui, lines.with_max_y(lines.center().y), title, 13.5, ink);
        single_line(
            ui,
            lines.with_min_y(lines.center().y + 1.),
            example,
            11.7,
            dim,
            false,
        );
        text(
            ui,
            row.right_center() - vec2(17., 0.),
            Align2::CENTER_CENTER,
            ic::CARET_RIGHT,
            13.,
            dim,
        );
        if i < 3 {
            rule(ui, row.bottom(), row.left() + 54., row.width() - 66.);
        }
        if r.clicked() {
            chat.choose(mode, true);
        }
    }
    ui.add_space(12.);
}

impl Panel<'_> {
    pub(super) fn show(&self, ui: &mut Ui, chat: &mut Chat, action: &mut Action) {
        let r = ui.available_rect_before_wrap();
        let w = r.width();
        ui.set_min_width(w);
        let o = r.min;
        let ink = ui.visuals().text_color();
        let dim = muted(ui);
        let accent = tint(ui);
        let dark = ui.visuals().dark_mode;
        let surface = if dark {
            Color::from_rgb(27, 32, 41)
        } else {
            Color::from_rgb(247, 249, 253)
        };
        ui.painter().rect_filled(r, 0., surface);
        ui.painter()
            .vline(r.left(), r.y_range(), Stroke::new(1., edge(ui)));
        let head = r.with_max_y(r.top() + 56.);
        let tile = xy(o, 16., 12., 32., 32.);
        depth::gradient(
            ui,
            tile,
            10,
            Color::from_rgb(69, 131, 248),
            Color::from_rgb(91, 78, 210),
        );
        spark(ui, tile.center() + vec2(-1., 1.), 11., Color::WHITE);
        spark(ui, tile.center() + vec2(7., -7.), 3.6, Color::WHITE);
        title_text(ui, xy(o, 58., 6., w - 174., 25.), "AI 助手", 15., ink);
        single_line(
            ui,
            xy(o, 58., 28., w - 174., 20.),
            self.name,
            11.8,
            dim,
            false,
        );
        for (i, (icon, tip)) in [
            (ic::PENCIL_SIMPLE_LINE, "新对话"),
            (ic::GEAR_SIX, "配置 AI 服务"),
            (ic::X, "关闭助手  ⌘I"),
        ]
        .into_iter()
        .enumerate()
        {
            let style = if i == 0 && self.busy {
                Style::Muted
            } else {
                Style::Tool
            };
            if control(
                ui,
                xy(o, w - 107. + i as f32 * 33., 12., 31., 32.),
                icon,
                tip,
                style,
                17.,
            )
            .clicked()
            {
                match i {
                    0 => chat.confirm_clear = !chat.confirm_clear,
                    1 => *action = Action::Settings,
                    _ => *action = Action::Close,
                }
            }
        }
        rule(ui, head.bottom(), head.left(), w);
        let now = ui.input(|i| i.time);
        if chat
            .notice
            .as_ref()
            .is_some_and(|(_, expires)| *expires < now)
        {
            chat.notice = None;
        }
        let height = if chat.edit_context || !chat.context.is_empty() {
            112.
        } else {
            0.
        };
        let composer_h = 136. + height;
        let compose = xy(o, 14., r.height() - composer_h - 35., w - 28., composer_h);
        let mut body = r
            .shrink2(vec2(16., 0.))
            .with_min_y(head.bottom() + 9.)
            .with_max_y(compose.top() - 12.);
        if !chat.error.is_empty() || self.blocked || chat.notice.is_some() {
            let note = body.with_min_y(body.bottom() - 33.);
            body.max.y -= 37.;
            let (msg, c) = if !chat.error.is_empty() {
                (
                    chat.error.as_str(),
                    if dark {
                        Color::from_rgb(251, 156, 148)
                    } else {
                        Color::from_rgb(177, 57, 53)
                    },
                )
            } else if self.blocked {
                ("另一个标签正在生成回答", dim)
            } else {
                (chat.notice.as_ref().unwrap().0.as_str(), accent)
            };
            ui.painter()
                .rect_filled(note, 7., surface.lerp_to_gamma(c, 0.09));
            single_line(
                ui,
                note.shrink2(vec2(10., 0.)).with_max_x(note.right() - 30.),
                msg,
                12.,
                c,
                false,
            );
            if !self.blocked
                && control(
                    ui,
                    note.with_min_x(note.right() - 29.),
                    ic::X,
                    "关闭提示",
                    Style::Tool,
                    13.,
                )
                .clicked()
            {
                chat.error.clear();
                chat.notice = None;
            }
        }
        if chat.confirm_clear {
            let confirm = body.with_max_y(body.top() + 36.);
            body.min.y += 43.;
            single_line(
                ui,
                confirm.with_max_x(confirm.right() - 124.),
                "清空此对话和草稿？",
                12.5,
                ink,
                false,
            );
            if control(
                ui,
                xy(confirm.min, confirm.width() - 114., 3., 50., 29.),
                "取消",
                "",
                Style::Tool,
                12.5,
            )
            .clicked()
            {
                chat.confirm_clear = false;
            }
            if control(
                ui,
                xy(confirm.min, confirm.width() - 59., 3., 59., 29.),
                "清空",
                "",
                Style::Danger,
                12.5,
            )
            .clicked()
            {
                *action = Action::Reset;
            }
        }
        if body.height() > 0. {
            let empty = chat.turns.is_empty() && !self.busy;
            let mut inner = child(ui, body.expand2(vec2(10., 0.)), "conversation");
            ScrollArea::vertical()
                .id_salt(("thread", self.id, empty))
                .auto_shrink([false, false])
                .stick_to_bottom(!empty)
                .show(&mut inner, |ui| {
                    Frame::new()
                        .inner_margin(e::Margin::symmetric(10, 5))
                        .show(ui, |ui| {
                            ui.set_width(body.width());
                            if empty {
                                starters(ui, chat);
                            } else {
                                message::conversation(ui, chat, self.busy, self.available, action);
                            }
                        });
                });
        }
        self.composer(ui, chat, compose, action);
        let foot = xy(o, 16., r.height() - 34., w - 32., 34.);
        text(
            ui,
            foot.left_center() + vec2(8., 0.),
            Align2::CENTER_CENTER,
            ic::SHIELD_CHECK,
            14.,
            dim,
        );
        single_line(
            ui,
            foot.with_min_x(foot.left() + 21.),
            "命令仅预览，需手动执行",
            11.5,
            dim,
            false,
        );
        if !chat.turns.is_empty() {
            let button = foot.with_min_x(foot.right() - 94.);
            let mut follow = !chat.standalone;
            if ui
                .put(
                    button,
                    e::Checkbox::new(&mut follow, R::new("连续对话").size(11.5)),
                )
                .on_hover_text("追问最多引用本标签最近 4 轮问答。关闭时仅发送本次内容，这一轮也不会被后续追问引用。")
                .changed()
            {
                chat.standalone = !follow;
            }
        }
    }

    fn composer(&self, ui: &mut Ui, chat: &mut Chat, r: Rect, action: &mut Action) {
        let accent = tint(ui);
        let dim = muted(ui);
        let o = r.min;
        let w = r.width();
        let prompt_id = e::Id::new(("assistant-prompt", self.id));
        let ctx_id = e::Id::new(("assistant-context", self.id));
        let focused = ui.memory(|m| m.has_focus(prompt_id) || m.has_focus(ctx_id));
        let submit =
            focused && ui.input_mut(|i| i.consume_key(e::Modifiers::COMMAND, e::Key::Enter));
        depth::card(ui, r, 15);
        if focused {
            ui.painter().rect_stroke(
                r,
                15.,
                Stroke::new(1.3, accent.gamma_multiply(0.72)),
                e::StrokeKind::Inside,
            );
        }
        let style = if self.busy { Style::Muted } else { Style::Link };
        let mode = control(
            ui,
            xy(o, 8., 7., 96., 26.),
            &format!(
                "{}  {}  {}",
                chat.mode.info().2,
                chat.mode.info().1,
                ic::CARET_DOWN
            ),
            "切换任务",
            style,
            12.,
        );
        e::Popup::menu(&mode).show(|ui| {
            ui.set_min_width(127.);
            for m in std::iter::once(Mode::Ask).chain(Mode::TASKS) {
                if ui
                    .selectable_label(m == chat.mode, format!("{}  {}", m.info().2, m.info().1))
                    .clicked()
                {
                    chat.choose(m, false);
                    ui.close();
                }
            }
        });
        if control(
            ui,
            xy(o, w - 105., 7., 97., 26.),
            &format!("{}  引用选区", ic::PAPERCLIP),
            "引用选中的终端文字，或手动添加上下文",
            if self.busy { Style::Muted } else { Style::Tool },
            12.5,
        )
        .clicked()
        {
            *action = Action::Attach;
        }
        if r.height() > 150. {
            let quote = xy(o, 11., 37., w - 22., 105.);
            ui.painter()
                .rect_filled(quote, 8., chrome(ui.visuals().dark_mode));
            let count = chat.context.encode_utf16().count();
            single_line(
                ui,
                xy(quote.min, 9., 2., quote.width() - 39., 23.),
                &format!("上下文  ·  {count} / 12000    请先移除敏感信息"),
                11.,
                if count > 12000 {
                    Color::from_rgb(220, 90, 53)
                } else {
                    dim
                },
                false,
            );
            if control(
                ui,
                xy(quote.min, quote.width() - 25., 1., 24., 24.),
                ic::X,
                "移除引用",
                if self.busy { Style::Muted } else { Style::Tool },
                14.,
            )
            .clicked()
            {
                chat.context.clear();
                chat.edit_context = false;
            }
            let mut q = child(
                ui,
                quote.shrink(9.).with_min_y(quote.top() + 28.),
                "attachment",
            );
            if self.busy {
                q.disable();
            }
            ScrollArea::vertical().id_salt(ctx_id).show(&mut q, |ui| {
                ui.add(
                    TextEdit::multiline(&mut chat.context)
                        .id(ctx_id)
                        .desired_width(f32::INFINITY)
                        .desired_rows(4)
                        .frame(false)
                        .font(FontId::monospace(12.5))
                        .hint_text("粘贴日志、命令或报错内容"),
                );
            });
        }
        let input = xy(o, 14., r.height() - 98., w - 28., 52.);
        let mut editor = child(ui, input, "question");
        let hint = if matches!(
            ui.ctx().os(),
            e::os::OperatingSystem::Mac | e::os::OperatingSystem::IOS
        ) {
            "输入问题，⌘ + Enter 发送"
        } else {
            "输入问题，Ctrl + Enter 发送"
        };
        if self.busy {
            single_line(ui, input, "正在生成回答…", 13., dim, false);
        } else {
            ScrollArea::vertical()
                .id_salt(prompt_id)
                .show(&mut editor, |ui| {
                    let edit = ui.add(
                        TextEdit::multiline(&mut chat.prompt)
                            .id(prompt_id)
                            .desired_width(f32::INFINITY)
                            .desired_rows(3)
                            .frame(false)
                            .font(FontId::proportional(14.))
                            .hint_text(R::new(hint).size(13.).color(dim)),
                    );
                    if edit.changed() {
                        chat.error.clear();
                    }
                    if std::mem::take(&mut chat.focus) {
                        edit.request_focus();
                    }
                });
        }
        let model = xy(o, 10., r.height() - 39., w - 64., 31.);
        let configured = !self.model.is_empty();
        let config = control(ui, model, "", "配置 AI 服务", Style::Tool, 12.);
        let color = if configured { dim } else { accent };
        text(
            ui,
            model.left_center() + vec2(13., 0.),
            Align2::CENTER_CENTER,
            ic::CPU,
            16.,
            color,
        );
        single_line(
            ui,
            model.with_min_x(model.left() + 27.),
            if configured {
                self.model
            } else {
                "配置模型  ›"
            },
            12.5,
            color,
            false,
        );
        if config.clicked() {
            *action = Action::Settings;
        }
        let can_send = !self.blocked && !chat.prompt.trim().is_empty();
        let button = xy(o, w - 43., r.height() - 41., 32., 32.);
        let send = ui.interact(
            button,
            ui.id().with("ai-send"),
            if self.busy || can_send {
                Sense::click()
            } else {
                Sense::hover()
            },
        );
        let color = if self.busy {
            Color::from_rgb(197, 72, 62)
        } else if !can_send {
            accent.gamma_multiply(0.4)
        } else if send.hovered() {
            Color::from_rgb(44, 125, 247)
        } else {
            BLUE
        };
        ui.painter().circle_filled(button.center(), 16., color);
        text(
            ui,
            button.center(),
            Align2::CENTER_CENTER,
            if self.busy { ic::STOP } else { ic::ARROW_UP },
            19.,
            Color::WHITE,
        );
        if self.busy {
            if send.on_hover_text("停止生成").clicked() {
                *action = Action::Stop;
            }
        } else if can_send && (submit || send.on_hover_text("发送问题").clicked()) {
            *action = Action::Ask;
        }
    }
}

pub(crate) fn settings(ui: &mut Ui, v: &mut V) {
    let w = ui.available_width();
    let ink = ui.visuals().text_color();
    let dim = muted(ui);
    let selected = v["provider"] == "ollama";
    let choices = bar(ui, 45.);
    for (i, (icon, caption, provider)) in [
        (ic::CPU, "Ollama", "ollama"),
        (ic::CLOUD, "OpenAI 兼容接口", "compatible"),
    ]
    .into_iter()
    .enumerate()
    {
        if control(
            ui,
            xy(
                choices.min,
                i as f32 * (w + 10.) * 0.5,
                0.,
                (w - 10.) * 0.5,
                38.,
            ),
            &format!("{icon}  {caption}"),
            "",
            if (i == 0) == selected {
                Style::On
            } else {
                Style::Outline
            },
            14.,
        )
        .clicked()
            && v["provider"] != provider
        {
            v["provider"] = provider.into();
            let local = "http://127.0.0.1:11434/v1";
            if provider == "compatible" && v["baseUrl"] == local {
                v["baseUrl"] = "".into();
            }
            if provider == "ollama" && t(&v["baseUrl"]).is_empty() {
                v["baseUrl"] = local.into();
            }
            v["apiKey"] = "".into();
        }
    }
    for (key, title, hint) in [
        (
            "baseUrl",
            "接口地址",
            if selected {
                "http://127.0.0.1:11434/v1"
            } else {
                "https://…/v1"
            },
        ),
        (
            "model",
            "模型名称",
            if selected {
                "输入已安装的模型名称"
            } else {
                "输入服务商提供的模型 ID"
            },
        ),
        (
            "apiKey",
            "API 密钥",
            if v["hasApiKey"] == true {
                "已保存，留空继续使用"
            } else {
                "本地服务无需认证时可留空"
            },
        ),
    ] {
        ui.add_space(9.);
        let label = bar(ui, 25.);
        title_text(ui, label, title, 13., ink);
        if key == "baseUrl" {
            text(
                ui,
                label.right_center(),
                Align2::RIGHT_CENTER,
                "HTTPS 或本机 HTTP，包含 /v1",
                11.5,
                dim,
            );
        }
        let input = bar(ui, 37.);
        let mut value = t(&v[key]).to_owned();
        let edit = ui.put(
            input,
            TextEdit::singleline(&mut value)
                .id_salt(("ai-setting", key))
                .password(key == "apiKey")
                .margin(vec2(10., 6.))
                .vertical_align(Align::Center)
                .min_size(vec2(0., 36.))
                .desired_width(f32::INFINITY)
                .hint_text(hint),
        );
        if edit.changed() {
            v[key] = value.into();
            if key == "apiKey" {
                v["clear"] = false.into();
            }
        }
    }
    ui.add_space(11.);
    if v["hasApiKey"] == true {
        toggle(ui, v, "clear", "移除已保存的密钥");
        if v["clear"] == true {
            v["apiKey"] = "".into();
        }
    }
    toggle(ui, v, "stream", "流式回答（逐步显示模型输出）");
    ui.add_space(13.);
    let hint = bar(ui, 39.);
    ui.painter()
        .rect_filled(hint, 8., chrome(ui.visuals().dark_mode));
    text(
        ui,
        hint.left_center() + vec2(19., 0.),
        Align2::CENTER_CENTER,
        ic::SHIELD_CHECK,
        17.,
        tint(ui),
    );
    single_line(
        ui,
        hint.with_min_x(hint.left() + 36.),
        "仅在发送问题时提交内容。更换服务或模型会清空对话记录。",
        12.,
        dim,
        false,
    );
}
