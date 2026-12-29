use super::*;

#[derive(Default)]
pub(super) enum ConnectionTest {
    #[default]
    Idle,
    Running,
    Success(String),
    Failed(String),
}

impl App {
    pub(crate) fn reset_ai_test(&mut self) {
        if matches!(
            std::mem::take(&mut self.assistant.test),
            ConnectionTest::Running
        ) {
            self.send(json!({"op":"cancelAiTest"}));
        }
    }

    pub(crate) fn receive_ai_test(&mut self, v: &V) {
        if self.dialog != "AI 服务"
            || v["seq"] != self.assistant.test_seq
            || !matches!(self.assistant.test, ConnectionTest::Running)
        {
            return;
        }
        self.assistant.test = if v["ok"] == true {
            let ms = v["elapsedMs"].as_u64().unwrap_or_default();
            let mode = if v["stream"] == true {
                "流式回答"
            } else {
                "普通回答"
            };
            ConnectionTest::Success(format!("{mode}  ·  {ms} 毫秒  ·  点击保存后应用配置"))
        } else {
            ConnectionTest::Failed(t(&v["message"]).into())
        };
    }

    pub(super) fn start_ai_test(&mut self) {
        self.alert.clear();
        self.assistant.test_seq += 1;
        self.assistant.test = ConnectionTest::Running;
        let mut msg = self.form.clone();
        msg["op"] = "testAi".into();
        msg["seq"] = self.assistant.test_seq.into();
        self.send(msg);
    }

    pub(crate) fn ai_test_button(&mut self, ui: &mut Ui, r: Rect) {
        let busy = matches!(self.assistant.test, ConnectionTest::Running);
        let (label, help) = if busy {
            ("停止测试", "停止等待模型回答")
        } else {
            ("测试连接", "使用当前填写的配置测试模型，不会保存更改")
        };
        let caption = format!("{}  {label}", if busy { ic::STOP } else { ic::PLUGS });
        if control(ui, r, &caption, help, Style::Outline, 13.).clicked() {
            if busy {
                self.reset_ai_test()
            } else {
                self.start_ai_test()
            }
        }
    }

    pub(crate) fn ai_settings(&mut self, ui: &mut Ui) {
        self.profile_settings(ui);
    }
}

impl ConnectionTest {
    pub(super) fn show(&self, ui: &mut Ui) {
        let dark = ui.visuals().dark_mode;
        let (title, detail, color, icon) = match self {
            Self::Idle => (
                "测试连接",
                "仅发送简短请求，可能计费。切换模型时不会转发其他对话。",
                tint(ui),
                ic::SHIELD_CHECK,
            ),
            Self::Running => (
                "正在测试连接…",
                "正在等待模型回答。测试不会保存配置或发送对话记录。",
                tint(ui),
                ic::ARROWS_CLOCKWISE,
            ),
            Self::Success(msg) => (
                "连接成功",
                msg.as_str(),
                if dark {
                    Color::from_rgb(97, 218, 172)
                } else {
                    Color::from_rgb(13, 117, 84)
                },
                ic::CHECK_CIRCLE,
            ),
            Self::Failed(msg) => (
                "连接失败",
                msg.as_str(),
                if dark {
                    Color::from_rgb(255, 169, 157)
                } else {
                    Color::from_rgb(177, 57, 53)
                },
                ic::WARNING_CIRCLE,
            ),
        };
        let hint = bar(ui, 58.);
        ui.painter().rect_filled(
            hint,
            9.,
            ui.visuals().window_fill.lerp_to_gamma(color, 0.075),
        );
        if matches!(self, Self::Running) {
            ui.put(
                xy(hint.min, 12., 19., 19., 19.),
                e::Spinner::new().size(16.),
            );
        } else {
            text(
                ui,
                hint.left_center() + vec2(21., 0.),
                Align2::CENTER_CENTER,
                icon,
                20.,
                color,
            );
        }
        title_text(
            ui,
            xy(hint.min, 41., 7., hint.width() - 50., 21.),
            title,
            13.,
            color,
        );
        let text_area = xy(hint.min, 41., 29., hint.width() - 50., 21.);
        single_line(
            ui,
            text_area,
            detail,
            12.,
            if matches!(self, Self::Failed(_)) {
                color
            } else {
                muted(ui)
            },
            false,
        );
        ui.interact(hint, ui.id().with("test-detail"), Sense::hover())
            .on_hover_text(detail);
    }
}

pub(super) fn new_origin(saved: &str, target: &str) -> Option<String> {
    let next = url::Url::parse(target.trim()).ok()?;
    if !matches!(next.scheme(), "https" | "http") || next.host().is_none() {
        return None;
    }
    let origin = next.origin();
    if url::Url::parse(saved).is_ok_and(|u| u.origin() == origin) {
        return None;
    }
    Some(origin.ascii_serialization())
}

pub(super) fn fields(ui: &mut Ui, v: &mut V, saved: &str) -> bool {
    let mut changed = false;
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
            changed = true;
            v["confirmOrigin"] = V::Null;
            let local = "http://127.0.0.1:11434/v1";
            if provider == "compatible" && v["baseUrl"] == local {
                v["baseUrl"] = "".into();
            }
            if provider == "ollama" && t(&v["baseUrl"]).is_empty() {
                v["baseUrl"] = local.into();
            }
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
                "已保存，留空沿用原密钥"
            } else if !selected {
                "填写此服务的 API 密钥，无需认证时可留空"
            } else {
                "本地服务无需认证时可留空"
            },
        ),
    ] {
        ui.add_space(9.);
        if key == "model" {
            let labels = bar(ui, 25.);
            let inputs = bar(ui, 37.);
            let middle = (w * 0.4).round();
            for (k, title, hint, x, width) in [
                ("profileName", "显示名称", "可选，便于切换", 0., middle - 6.),
                ("model", "模型 ID", hint, middle + 6., w - middle - 6.),
            ] {
                title_text(ui, xy(labels.min, x, 0., width, 25.), title, 13., ink);
                let mut val = t(&v[k]).to_owned();
                if ui
                    .put(
                        xy(inputs.min, x, 0., width, 37.),
                        TextEdit::singleline(&mut val)
                            .id_salt(("ai-setting", k))
                            .margin(vec2(10., 6.))
                            .min_size(vec2(0., 36.))
                            .vertical_align(Align::Center)
                            .desired_width(f32::INFINITY)
                            .hint_text(hint),
                    )
                    .changed()
                {
                    v[k] = val.into();
                    changed = true;
                }
            }
            continue;
        }
        let label = bar(ui, 25.);
        title_text(ui, label, title, 13., ink);
        if key == "baseUrl" {
            let root = !selected
                && url::Url::parse(t(&v[key]).trim()).is_ok_and(|u| {
                    u.host_str() != Some("api.deepseek.com")
                        && u.path() == "/"
                        && u.query().is_none()
                        && u.fragment().is_none()
                });
            if root
                && control(
                    ui,
                    label.with_min_x(label.right() - 90.),
                    "补上 /v1",
                    "仅在服务商使用标准 /v1 路径时添加",
                    Style::Link,
                    12.,
                )
                .clicked()
            {
                v[key] = format!("{}/v1", t(&v[key]).trim().trim_end_matches('/')).into();
                changed = true;
            }
            if !root {
                text(
                    ui,
                    label.right_center(),
                    Align2::RIGHT_CENTER,
                    "填写基础地址，自动追加 /chat/completions",
                    11.5,
                    dim,
                );
            }
        } else if key == "apiKey" && v["hasApiKey"] == true {
            let mut clear = v["clear"] == true;
            if ui
                .put(
                    label.with_min_x(label.right() - 125.),
                    e::Checkbox::new(&mut clear, R::new("移除已保存密钥").size(12.)),
                )
                .changed()
            {
                v["clear"] = clear.into();
                v["confirmOrigin"] = V::Null;
                if clear {
                    v["apiKey"] = "".into();
                }
                changed = true;
            }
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
                .hint_text(if key == "apiKey" && v["clear"] == true {
                    "保存时移除密钥，测试将不带密钥"
                } else {
                    hint
                }),
        );
        if edit.changed() {
            v[key] = value.into();
            changed = true;
            if key == "apiKey" || key == "baseUrl" {
                v["confirmOrigin"] = V::Null;
            }
            if key == "apiKey" {
                v["clear"] = false.into();
            }
        }
    }
    ui.add_space(10.);
    if v["hasApiKey"] == true && t(&v["apiKey"]).trim().is_empty() && v["clear"] != true {
        if let Some(origin) = new_origin(saved, t(&v["baseUrl"])) {
            let mut confirmed = t(&v["confirmOrigin"]) == origin;
            let confirm = ui
                .checkbox(
                    &mut confirmed,
                    R::new(format!("允许将已保存的密钥用于 {origin}")).size(12.5),
                )
                .on_hover_text("服务地址已变化。仅在信任该地址时勾选，或输入新的密钥。");
            if confirm.changed() {
                v["confirmOrigin"] = if confirmed { origin.into() } else { V::Null };
                changed = true;
            }
            ui.add_space(5.);
        }
    }
    let mut stream = v["stream"] == true;
    if ui
        .checkbox(&mut stream, "流式回答（逐步显示模型输出）")
        .changed()
    {
        v["stream"] = stream.into();
        changed = true;
    }
    ui.add_space(10.);
    changed
}
