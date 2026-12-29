use super::*;

pub(super) enum Block<'a> {
    Text(&'a str),
    Code {
        lang: &'a str,
        body: &'a str,
        shell: bool,
    },
}

pub(super) fn can_preview(body: &str) -> bool {
    !body.trim().is_empty()
        && body.lines().all(|line| {
            !line.chars().any(|c| {
                (c.is_control() && c != '\t')
                    || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        })
}

// Only closed, explicitly labelled shell fences offer a terminal preview.
// Plain text, logs and other languages can still be selected and copied.
pub(super) fn blocks(reply: &str) -> Vec<Block<'_>> {
    let mut parts = vec![];
    let mut offset = 0;
    let mut start = 0;
    let mut language = None;
    for line in reply.split_inclusive('\n') {
        let end = offset + line.len();
        let trimmed = line.trim();
        if let Some(lang) = language {
            if trimmed == "```" {
                let body = reply[start..offset].trim_end_matches(['\n', '\r']);
                let shell =
                    matches!(lang, "sh" | "bash" | "zsh" | "shell" | "fish") && can_preview(body);
                parts.push(Block::Code { lang, body, shell });
                language = None;
                start = end;
            }
        } else if let Some(info) = trimmed.strip_prefix("```") {
            let paragraph = reply[start..offset].trim();
            if !paragraph.is_empty() {
                parts.push(Block::Text(paragraph));
            }
            language = Some(info.trim());
            start = end;
        }
        offset = end;
    }
    if let Some(lang) = language {
        parts.push(Block::Code {
            lang,
            body: &reply[start..],
            shell: false,
        });
    } else if !reply[start..].trim().is_empty() {
        parts.push(Block::Text(reply[start..].trim()));
    }
    parts
}

fn prose(ui: &mut Ui, body: &str) {
    let mut job = e::text::LayoutJob::default();
    let mut lines = body.lines().peekable();
    while let Some(line) = lines.next() {
        let heading = line.starts_with("# ") || line.starts_with("## ") || line.starts_with("### ");
        let mut rest = if heading {
            line.trim_start_matches('#').trim_start()
        } else {
            line
        };
        let mut strong = heading;
        let mut code = false;
        while !rest.is_empty() {
            let next = rest.find('`').unwrap_or(rest.len()).min(if code {
                rest.len()
            } else {
                rest.find("**").unwrap_or(rest.len())
            });
            let part = &rest[..next];
            job.append(
                part,
                0.,
                e::TextFormat {
                    font_id: if code {
                        FontId::monospace(13.)
                    } else {
                        FontId::new(if heading { 15. } else { 13.5 }, title_family())
                    },
                    line_height: Some(22.),
                    color: if code || strong {
                        tint(ui)
                    } else {
                        ui.visuals().text_color()
                    },
                    background: if code {
                        ui.visuals().selection.bg_fill
                    } else {
                        Color::TRANSPARENT
                    },
                    ..Default::default()
                },
            );
            rest = &rest[next..];
            if let Some(s) = rest.strip_prefix("**") {
                strong = !strong;
                rest = s;
            } else if let Some(s) = rest.strip_prefix('`') {
                code = !code;
                rest = s;
            }
        }
        if lines.peek().is_some() {
            job.append(
                "\n",
                0.,
                e::TextFormat {
                    font_id: FontId::proportional(10.),
                    ..Default::default()
                },
            );
        }
    }
    ui.add(e::Label::new(job).selectable(true).wrap());
}

fn code(ui: &mut Ui, lang: &str, body: &str, preview: bool, action: &mut Action) {
    let dark = ui.visuals().dark_mode;
    let shade = Color::from_rgb(28, 37, 54);
    Frame::new()
        .fill(shade)
        .corner_radius(10.)
        .inner_margin(11)
        .stroke(Stroke::new(1., if dark { edge(ui) } else { shade }))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            let head = bar(ui, 23.);
            let mut right = head.right();
            let mut button = |label: &str, w: f32| {
                let rect = Rect::from_min_size(e::pos2(right - w, head.top()), vec2(w, 23.));
                right -= w + 4.;
                let r = ui
                    .interact(rect, ui.next_auto_id(), Sense::click())
                    .on_hover_cursor(e::CursorIcon::PointingHand);
                ui.skip_ahead_auto_ids(1);
                if r.hovered() {
                    ui.painter()
                        .rect_filled(rect, 5., Color::from_white_alpha(28));
                }
                text(
                    ui,
                    rect.center(),
                    Align2::CENTER_CENTER,
                    label,
                    12.,
                    Color::from_rgb(212, 226, 249),
                );
                r.clicked()
            };
            if preview && button(&format!("{}  预览", ic::TERMINAL), 55.) {
                *action = Action::Draft(body.replace("\r\n", "\n").replace('\r', ""));
            }
            if button(&format!("{}  复制", ic::COPY), 55.) {
                *action = Action::Copy(body.to_string());
            }
            single_line(
                ui,
                head.with_max_x(right),
                if lang.is_empty() { "代码" } else { lang },
                12.,
                Color::from_rgb(133, 211, 216),
                false,
            );
            ui.add_space(7.);
            ui.painter().hline(
                ui.max_rect().x_range(),
                ui.cursor().top(),
                Stroke::new(1., Color::from_white_alpha(32)),
            );
            ui.add_space(8.);
            ui.add(
                e::Label::new(
                    R::new(body)
                        .monospace()
                        .size(13.)
                        .color(Color::from_rgb(231, 240, 254)),
                )
                .selectable(true)
                .wrap(),
            );
        });
}

pub(super) fn conversation(
    ui: &mut Ui,
    chat: &Chat,
    busy: bool,
    preview: bool,
    action: &mut Action,
) {
    let w = ui.available_width();
    ui.spacing_mut().item_spacing.y = 9.;
    let pending = busy.then_some((&chat.prompt, &chat.partial, !chat.context.is_empty()));
    for (i, (prompt, reply, attached)) in chat
        .turns
        .iter()
        .map(|t| (&t.prompt, &t.reply, t.attached))
        .chain(pending)
        .enumerate()
    {
        let streaming = i == chat.turns.len();
        ui.push_id(i, |ui| {
            ui.set_width(w);
            ui.with_layout(e::Layout::top_down(Align::RIGHT), |ui| {
                Frame::new()
                    .fill(ui.visuals().selection.bg_fill)
                    .corner_radius(e::CornerRadius {
                        ne: 4,
                        ..e::CornerRadius::same(13)
                    })
                    .inner_margin(e::Margin::symmetric(13, 10))
                    .show(ui, |ui| {
                        let font = FontId::new(14., title_family());
                        let ink = ui.visuals().text_color();
                        let max = w - 55.;
                        let text_width = ui
                            .painter()
                            .layout(prompt.clone(), font.clone(), ink, max)
                            .size()
                            .x;
                        let min = if attached { 105. } else { 16. };
                        ui.set_max_width((text_width.ceil() + 2.).clamp(min, max));
                        ui.with_layout(e::Layout::top_down(Align::LEFT), |ui| {
                            ui.add(
                                e::Label::new(R::new(prompt).font(font).color(ink))
                                    .wrap()
                                    .selectable(true),
                            );
                            if attached {
                                ui.label(
                                    R::new(format!("{}  已引用上下文", ic::PAPERCLIP))
                                        .size(11.5)
                                        .color(tint(ui)),
                                );
                            }
                        });
                    });
            });
            let head = bar(ui, 26.);
            super::view::spark(ui, head.left_center() + vec2(10., 0.), 9., tint(ui));
            title_text(
                ui,
                head.with_min_x(head.left() + 26.),
                "winshaw AI",
                13.,
                ui.visuals().text_color(),
            );
            if streaming {
                ui.put(
                    head.with_min_x(head.right() - 24.),
                    e::Spinner::new().size(16.),
                );
            } else {
                if control(
                    ui,
                    head.with_min_x(head.right() - 28.),
                    ic::COPY,
                    "复制完整回答",
                    Style::Tool,
                    16.,
                )
                .clicked()
                {
                    *action = Action::Copy(reply.clone());
                }
                if control(
                    ui,
                    xy(head.min, w - 60., 0., 28., 26.),
                    ic::PENCIL_SIMPLE,
                    "重新编辑问题",
                    Style::Tool,
                    16.,
                )
                .clicked()
                {
                    *action = Action::Edit(prompt.clone());
                }
            }
            ui.spacing_mut().item_spacing.y = 8.;
            ui.add_space(5.);
            if streaming && reply.is_empty() {
                ui.label(R::new("正在等待模型回答…").color(muted(ui)));
            }
            for item in blocks(reply) {
                match item {
                    Block::Text(body) => prose(ui, body),
                    Block::Code { lang, body, shell } => {
                        code(ui, lang, body, shell && !streaming && preview, action)
                    }
                }
            }
        });
        ui.add_space(9.);
    }
}
