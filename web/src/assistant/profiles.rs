use super::*;

pub(super) fn name(p: &V) -> &str {
    let alias = t(&p["profileName"]);
    if alias.is_empty() {
        t(&p["model"])
    } else {
        alias
    }
}

fn preset(label: &str) -> V {
    let (provider, base, model) = match label {
        "DeepSeek" => ("compatible", "https://api.deepseek.com", "deepseek-flash"),
        "OpenAI" => ("compatible", "https://api.openai.com/v1", "gpt-4.1-mini"),
        "Ollama" => ("ollama", "http://127.0.0.1:11434/v1", ""),
        _ => ("compatible", "", ""),
    };
    json!({"newProfile":true,"provider":provider,"baseUrl":base,"model":model,
        "profileName":if label=="自定义"{""}else{label},"stream":true})
}

fn row(ui: &mut Ui, p: &V, selected: bool, active: bool) -> bool {
    let label = name(p);
    let base = t(&p["baseUrl"]);
    let model = t(&p["model"]);
    let host = url::Url::parse(base).ok();
    let caption = if label == model {
        host.as_ref().and_then(|u| u.host_str()).unwrap_or(base)
    } else {
        model
    };
    let r = bar(ui, 48.);
    let hit = ui
        .interact(
            r,
            ui.id().with(("profile", t(&p["profileId"]))),
            Sense::click(),
        )
        .on_hover_cursor(e::CursorIcon::PointingHand)
        .on_hover_text(format!("{model}\n{base}"));
    let color = tint(ui);
    if selected || hit.hovered() {
        ui.painter().rect_filled(
            r.shrink(1.),
            8.,
            if selected {
                ui.visuals().selection.bg_fill
            } else {
                chrome(ui.visuals().dark_mode)
            },
        );
    }
    let point = r.left_center() + vec2(19., 0.);
    text(
        ui,
        point,
        Align2::CENTER_CENTER,
        if p["provider"] == "ollama" {
            ic::CPU
        } else {
            ic::CLOUD
        },
        17.,
        if selected { color } else { muted(ui) },
    );
    let w = r.width() - 65.;
    title_text(
        ui,
        xy(r.min, 36., 4., w, 21.),
        label,
        13.,
        if selected {
            color
        } else {
            ui.visuals().text_color()
        },
    );
    single_line(
        ui,
        xy(r.min, 36., 24., w, 18.),
        caption,
        11.3,
        muted(ui),
        false,
    );
    if active {
        text(
            ui,
            r.right_center() - vec2(15., 0.),
            Align2::CENTER_CENTER,
            ic::CHECK,
            16.,
            color,
        );
    }
    hit.clicked()
}

pub(super) fn picker(button: &e::Response, cfg: &V, action: &mut Action) {
    e::Popup::menu(button).width(266.).show(|ui| {
        ui.set_width(258.);
        ui.spacing_mut().item_spacing = vec2(0., 0.);
        let head = bar(ui, 30.);
        title_text(ui, head.shrink2(vec2(10., 0.)), "切换模型", 12., muted(ui));
        ScrollArea::vertical().max_height(248.).show(ui, |ui| {
            ui.set_width(ui.available_width());
            for p in list(&cfg["profiles"]) {
                let current = p["profileId"] == cfg["profileId"];
                if row(ui, p, current, current) {
                    if !current {
                        *action = Action::Switch(t(&p["profileId"]).into());
                    }
                    ui.close();
                }
            }
        });
        ui.add_space(5.);
        ui.separator();
        let r = bar(ui, 36.);
        if control(
            ui,
            r,
            &format!("{}  添加或管理模型", ic::GEAR_SIX),
            "",
            Style::Link,
            13.,
        )
        .clicked()
        {
            *action = Action::Settings;
            ui.close();
        }
    });
}

#[derive(Default)]
pub(super) struct Editor {
    dirty: bool,
    pending: Option<Change>,
    revision: u64,
}
enum Change {
    Load(V),
    Delete,
}

impl App {
    pub(super) fn open_ai_settings(&mut self) {
        let mut form = self.data["ai"].clone();
        if let Some(obj) = form.as_object_mut() {
            obj.remove("profiles");
        }
        self.assistant.editor = Editor {
            revision: self.assistant.editor.revision + 1,
            ..Default::default()
        };
        self.open("AI 服务", form);
    }

    pub(super) fn profile_settings(&mut self, ui: &mut Ui) {
        let full = ui.available_width();
        if full < 610. {
            ui.collapsing("已保存模型与添加选项", |ui| {
                self.profile_sidebar(ui)
            });
            ui.add_space(8.);
            self.profile_fields(ui);
            return;
        }
        let left = (full * 0.31).min(226.);
        ui.spacing_mut().item_spacing.x = 22.;
        ui.horizontal_top(|ui| {
            ui.allocate_ui_with_layout(vec2(left, 0.), e::Layout::top_down(Align::Min), |ui| {
                ui.set_width(left);
                self.profile_sidebar(ui);
            });
            let pos = ui.cursor().min;
            ui.painter()
                .vline(pos.x - 11., pos.y..=pos.y + 357., Stroke::new(1., edge(ui)));
            ui.vertical(|ui| {
                ui.set_width(full - left - 22.);
                self.profile_fields(ui);
            });
        });
    }

    fn profile_fields(&mut self, ui: &mut Ui) {
        let saved = list(&self.data["ai"]["profiles"])
            .iter()
            .find(|p| p["profileId"] == self.form["profileId"])
            .map(|p| t(&p["baseUrl"]))
            .unwrap_or("");
        let revision = self.assistant.editor.revision;
        let edited = ui
            .push_id(("profile-editor", revision), |ui| {
                ui.set_width(ui.available_width());
                super::settings::fields(ui, &mut self.form, saved)
            })
            .inner;
        if edited {
            self.assistant.editor.dirty = true;
            self.assistant.editor.pending = None;
            self.reset_ai_test();
            self.alert.clear();
        }
        self.assistant.test.show(ui);
    }

    fn profile_sidebar(&mut self, ui: &mut Ui) {
        let cfg = &self.data["ai"];
        let items = list(&cfg["profiles"]);
        let mut change = None;
        let head = bar(ui, 30.);
        title_text(
            ui,
            head,
            &format!("已保存模型  ·  {}", items.len()),
            13.,
            ui.visuals().text_color(),
        );
        let selected = self.form["profileId"].is_string() && !items.is_empty();
        if selected
            && control(
                ui,
                head.with_min_x(head.right() - 30.),
                ic::TRASH,
                "删除当前编辑的模型及其密钥",
                Style::Tool,
                16.,
            )
            .clicked()
        {
            self.assistant.editor.pending = Some(Change::Delete);
        }
        ui.add_space(5.);
        let r = bar(ui, 181.);
        if items.is_empty() {
            ui.painter()
                .rect_filled(r, 9., chrome(ui.visuals().dark_mode));
            text(
                ui,
                r.center() - vec2(0., 26.),
                Align2::CENTER_CENTER,
                ic::CPU,
                26.,
                tint(ui),
            );
            text(
                ui,
                r.center() + vec2(0., 7.),
                Align2::CENTER_CENTER,
                "还没有保存的模型",
                13.,
                muted(ui),
            );
            text(
                ui,
                r.center() + vec2(0., 30.),
                Align2::CENTER_CENTER,
                "选择下方服务开始配置",
                12.,
                muted(ui),
            );
        } else {
            let mut inner = ui.new_child(e::UiBuilder::new().max_rect(r).id_salt("profiles"));
            inner.set_clip_rect(r.intersect(ui.clip_rect()));
            ScrollArea::vertical()
                .auto_shrink([false, false])
                .show(&mut inner, |ui| {
                    for p in items {
                        let same = self.form["profileId"] == p["profileId"];
                        if row(ui, p, same, p["profileId"] == cfg["profileId"]) && !same {
                            change = Some(Change::Load(p.clone()));
                        }
                    }
                });
        }
        ui.add_space(11.);
        let divider = bar(ui, 1.);
        rule(ui, divider.top(), divider.left(), divider.width());
        ui.add_space(10.);
        if let Some(pending) = self.assistant.editor.pending.as_ref() {
            let deleting = matches!(pending, Change::Delete);
            let title = bar(ui, 28.);
            title_text(
                ui,
                title,
                if deleting {
                    "删除这个模型和密钥？"
                } else {
                    "放弃本次修改？"
                },
                13.,
                ui.visuals().text_color(),
            );
            let detail = bar(ui, 25.);
            single_line(
                ui,
                detail,
                if deleting {
                    name(&self.form)
                } else {
                    "未保存的修改将丢失"
                },
                12.,
                muted(ui),
                false,
            );
            ui.add_space(9.);
            let r = bar(ui, 34.);
            if control(
                ui,
                r.with_max_x(r.center().x - 4.),
                "取消",
                "",
                Style::Outline,
                13.,
            )
            .clicked()
            {
                self.assistant.editor.pending = None;
            } else if control(
                ui,
                r.with_min_x(r.center().x + 4.),
                if deleting { "删除" } else { "放弃" },
                "",
                Style::Danger,
                13.,
            )
            .clicked()
            {
                change = self.assistant.editor.pending.take();
                self.assistant.editor.dirty = false;
            }
        } else {
            let top = bar(ui, 28.);
            title_text(ui, top, "添加模型", 13., ui.visuals().text_color());
            ui.add_space(6.);
            let r = bar(ui, 78.);
            let width = (r.width() - 8.) * 0.5;
            for (i, label) in ["DeepSeek", "OpenAI", "Ollama", "自定义"]
                .iter()
                .enumerate()
            {
                let b = xy(
                    r.min,
                    (i % 2) as f32 * (width + 8.),
                    (i / 2) as f32 * 41.,
                    width,
                    34.,
                );
                if control(
                    ui,
                    b,
                    &format!("{} {label}", ic::PLUS),
                    "新建独立配置，不会沿用其他密钥",
                    Style::Outline,
                    12.5,
                )
                .clicked()
                {
                    change = Some(Change::Load(preset(label)));
                }
            }
        }
        if let Some(change) = change {
            if self.assistant.editor.dirty {
                self.assistant.editor.pending = Some(change);
                return;
            }
            self.reset_ai_test();
            self.alert.clear();
            match change {
                Change::Load(v) => {
                    self.assistant.editor.pending = None;
                    self.assistant.editor.revision += 1;
                    self.form = v;
                }
                Change::Delete => {
                    self.saving = true;
                    self.send(json!({"op":"deleteAi","profileId":self.form["profileId"],"request":"form"}));
                }
            }
        }
    }
}
