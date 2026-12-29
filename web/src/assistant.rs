//! Conversation state lives only in the window, scoped to its terminal tab.
use super::*;
use e::{Align2, FontId, Rect, Sense};
mod message;
mod profiles;
mod settings;
#[cfg(test)]
mod tests;
pub(super) mod view;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Mode {
    #[default]
    Ask,
    Command,
    Explain,
    Error,
    Logs,
}

impl Mode {
    const TASKS: [Self; 4] = [Self::Command, Self::Explain, Self::Error, Self::Logs];
    fn info(self) -> (&'static str, &'static str, &'static str, &'static str) {
        match self {
            Self::Ask => ("ask", "自由问答", ic::CHAT_CIRCLE_DOTS, ""),
            Self::Command => (
                "command",
                "生成命令",
                ic::TERMINAL,
                "列出占用磁盘最多的 10 个目录",
            ),
            Self::Explain => (
                "explain",
                "解释命令",
                ic::CODE,
                "逐项解释 tar -xzvf backup.tar.gz",
            ),
            Self::Error => ("error", "排查报错", ic::BUG, "SSH 连接超时，该从哪里排查？"),
            Self::Logs => (
                "logs",
                "分析日志",
                ic::LIST_MAGNIFYING_GLASS,
                "从日志中找出异常和可能的原因",
            ),
        }
    }
}

struct Turn {
    prompt: String,
    reply: String,
    attached: bool,
    standalone: bool,
}

#[derive(Default)]
struct Chat {
    mode: Mode,
    prompt: String,
    context: String,
    edit_context: bool,
    candidate: String,
    turns: VecDeque<Turn>,
    partial: String,
    focus: bool,
    error: String,
    confirm_clear: bool,
    standalone: bool,
    preview: Option<String>,
    notice: Option<(String, f64)>,
}

impl Chat {
    fn choose(&mut self, mode: Mode, example: bool) {
        if example && (self.prompt.trim().is_empty() || self.prompt == self.mode.info().3) {
            self.prompt = if self.context.is_empty() {
                mode.info().3
            } else {
                match mode {
                    Mode::Ask => "",
                    Mode::Command => "根据引用的内容给出合适的命令。",
                    Mode::Explain => "请逐项解释这段命令的用途和风险。",
                    Mode::Error => "请分析报错原因并给出排查步骤。",
                    Mode::Logs => "从日志中找出异常和可能的原因",
                }
            }
            .into();
        }
        self.mode = mode;
        self.focus = true;
    }

    pub(super) fn attach(&mut self, value: String) {
        if !self.context.is_empty() {
            self.context.push('\n');
        }
        self.context.push_str(&value);
        self.edit_context = true;
        self.candidate.clear();
        self.focus = true;
    }

    fn history(&self) -> Vec<V> {
        if self.standalone {
            return vec![];
        }
        let mut budget: usize = 16000;
        let mut turns = vec![];
        for t in self.turns.iter().rev().take(4) {
            if t.standalone {
                continue;
            }
            let size = t.prompt.encode_utf16().count() + t.reply.encode_utf16().count();
            if size > budget {
                break;
            }
            budget -= size;
            turns.push(json!({"prompt":t.prompt,"reply":t.reply}));
        }
        turns.reverse();
        turns
    }

    fn valid(&self) -> Result<(), &'static str> {
        if self.prompt.trim().is_empty() {
            return Err("请先输入问题");
        }
        if self.prompt.encode_utf16().count() > 4000 {
            return Err("问题超过 4,000 字符，请缩短后再发送");
        }
        if self.context.encode_utf16().count() > 12000 {
            return Err("引用超过 12,000 字符，请先删减");
        }
        if self.context.contains('\0') || self.prompt.contains('\0') {
            return Err("请移除内容中的空字符");
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Assistant {
    chats: HashMap<String, Chat>,
    archived: HashMap<String, HashMap<String, Chat>>,
    editor: profiles::Editor,
    pending: Option<String>,
    seq: u64,
    test: settings::ConnectionTest,
    test_seq: u64,
}

impl Assistant {
    pub(super) fn busy(&self, id: &str) -> bool {
        self.pending.as_deref() == Some(id)
    }
    fn chat(&mut self, id: &str) -> &mut Chat {
        self.chats.entry(id.to_owned()).or_default()
    }

    fn ask(&mut self, id: &str) -> Option<V> {
        if self.pending.is_some() {
            return None;
        }
        let c = self.chat(id);
        if let Err(error) = c.valid() {
            c.error = error.into();
            return None;
        }
        c.error.clear();
        c.partial.clear();
        c.notice = None;
        c.confirm_clear = false;
        let mut message = json!({"op":"askAi","mode":c.mode.info().0,"prompt":c.prompt.trim(),
                                "context":c.context,"history":c.history()});
        self.seq += 1;
        self.pending = Some(id.to_owned());
        message["seq"] = self.seq.into();
        Some(message)
    }

    pub(super) fn receive(&mut self, v: &V) {
        if v["seq"] != self.seq {
            return;
        }
        let Some(tab) = self.pending.as_ref() else {
            return;
        };
        let Some(chat) = self.chats.get_mut(tab) else {
            return;
        };
        if v["event"] == "aiPartial" {
            chat.partial = t(&v["text"]).into();
            return;
        }
        self.pending = None;
        chat.partial.clear();
        if v["event"] == "error" {
            chat.error = t(&v["message"]).into();
            return;
        }
        if chat.turns.len() >= 12 {
            chat.turns.pop_front();
        }
        chat.turns.push_back(Turn {
            prompt: std::mem::take(&mut chat.prompt),
            reply: t(&v["text"]).into(),
            attached: !chat.context.is_empty(),
            standalone: chat.standalone,
        });
        chat.context.clear();
        chat.edit_context = false;
        chat.mode = Mode::Ask;
    }

    fn stop(&mut self, id: &str) -> bool {
        if self.pending.as_deref() != Some(id) {
            return false;
        }
        self.pending = None;
        self.chat(id).partial.clear();
        true
    }

    pub(super) fn selected(&mut self, id: &str, selection: String) {
        if self.pending.as_deref() != Some(id) {
            let chat = self.chat(id);
            if selection.encode_utf16().count() > 12000 {
                chat.error = "选区超过 12,000 字符，请重新选择".into();
                return;
            }
            chat.attach(selection);
            if chat.prompt.trim().is_empty() {
                chat.prompt = "请分析这段终端输出，并给出下一步建议。".into();
            }
        }
    }
}

impl App {
    pub(super) fn toggle_assistant(&mut self) {
        self.ai = !self.ai || self.focus;
        self.focus = false;
        // Opening a side panel resizes the PTY, which clears its selection.
        // Keep the pre-resize selection available, without attaching it.
        let selected = if self.ai && !self.file_view {
            self.current()
                .map(|i| self.tabs[i].selected())
                .unwrap_or_default()
        } else {
            String::new()
        };
        let chat = self.assistant.chat(&self.active);
        chat.candidate = selected.chars().take(12001).collect();
        chat.focus = self.ai;
    }

    pub(super) fn forget_assistant(&mut self, id: &str) {
        if self.assistant.stop(id) {
            self.send(json!({"op":"cancelAi"}));
        }
        self.assistant.chats.remove(id);
        for chats in self.assistant.archived.values_mut() {
            chats.remove(id);
        }
    }

    pub(super) fn model_changed(&mut self, next: &V) {
        let old = &self.data["ai"];
        let previous = t(&old["profileId"]);
        let target = t(&next["profileId"]);
        let profiles = list(&next["profiles"]);
        let unchanged = |p: &V| {
            profiles.iter().any(|n| {
                ["profileId", "model", "baseUrl", "provider"]
                    .iter()
                    .all(|k| p[k] == n[k])
            })
        };
        self.assistant.archived.retain(|id, _| {
            list(&old["profiles"])
                .iter()
                .any(|p| p["profileId"] == *id && unchanged(p))
        });
        if self.ready && previous != target && !t(&old["model"]).is_empty() {
            if self.assistant.pending.take().is_some() {
                self.io.send(json!({"op":"cancelAi"}));
            }
            let mut chats = std::mem::take(&mut self.assistant.chats);
            if unchanged(old) {
                for c in chats.values_mut() {
                    c.preview = None;
                    c.partial.clear();
                    c.focus = false;
                }
                self.assistant.archived.insert(previous.into(), chats);
            }
            self.assistant.chats = self.assistant.archived.remove(target).unwrap_or_default();
            return;
        }
        if self.ready
            && ["provider", "baseUrl", "model"]
                .iter()
                .any(|k| self.data["ai"][k] != next[k])
        {
            if self.assistant.pending.take().is_some() {
                self.send(json!({"op":"cancelAi"}));
            }
            for chat in self.assistant.chats.values_mut() {
                chat.turns.clear();
                chat.preview = None;
                chat.partial.clear();
                chat.error.clear();
                chat.confirm_clear = false;
            }
        }
    }
}

#[derive(Default)]
enum Action {
    #[default]
    None,
    Ask,
    Stop,
    Reset,
    Settings,
    Switch(String),
    Close,
    Attach,
    Copy(String),
    Draft(String),
    Edit(String),
}

impl App {
    pub(super) fn ai_panel(&mut self, ctx: &Context) {
        let id = self.active.clone();
        let current = self.current();
        let name = current
            .map(|i| self.tabs[i].name.as_str())
            .unwrap_or("独立对话");
        let busy = self.assistant.busy(&id);
        let blocked = self.assistant.pending.is_some() && !busy;
        let model = t(&self.data["ai"]["model"]);
        let available = current.is_some_and(|i| self.tabs[i].status == "已连接");
        let chat = self.assistant.chat(&id);
        let panel = view::Panel {
            name,
            model,
            config: &self.data["ai"],
            busy,
            blocked,
            available,
            id: &id,
        };
        let mut action = Action::None;
        let max = (ctx.available_rect().width() - 310.).clamp(306., 555.);
        e::SidePanel::right("assistant")
            .resizable(true)
            .width_range(306.0..=max)
            .default_width(378_f32.min(max))
            .frame(Frame::new().fill(ctx.style().visuals.panel_fill))
            .show(ctx, |ui| panel.show(ui, chat, &mut action));
        let mut notify = None;
        match action {
            Action::Ask if model.trim().is_empty() => self.open_ai_settings(),
            Action::Ask => {
                if let Some(mut msg) = self.assistant.ask(&id) {
                    let ai = &self.data["ai"];
                    msg["profileId"] = ai["profileId"].clone();
                    msg["expected"] = json!({"provider":ai["provider"],"baseUrl":ai["baseUrl"],"model":ai["model"]});
                    self.send(msg);
                }
            }
            Action::Stop => {
                if self.assistant.stop(&id) {
                    self.send(json!({"op":"cancelAi"}));
                    notify = Some("已停止，问题已保留");
                }
            }
            Action::Reset => {
                *chat = Chat {
                    focus: true,
                    ..Default::default()
                }
            }
            Action::Settings => self.open_ai_settings(),
            Action::Switch(profile) => self.send(json!({"op":"selectAi","profileId":profile})),
            Action::Close => self.toggle_assistant(),
            Action::Copy(text) => {
                ctx.copy_text(text);
                notify = Some("已复制到剪贴板");
            }
            Action::Edit(text) if !busy => {
                if chat.prompt.is_empty() {
                    chat.prompt = text;
                    chat.focus = true;
                } else {
                    notify = Some("请先处理输入框里的草稿");
                }
            }
            Action::Attach if !busy => {
                let mut selection = current.map(|i| self.tabs[i].selected()).unwrap_or_default();
                if selection.is_empty() {
                    selection = std::mem::take(&mut chat.candidate);
                }
                if selection.encode_utf16().count() > 12000 {
                    chat.error = "选区超过 12,000 字符，请重新选择".into();
                } else if selection.is_empty() {
                    chat.edit_context = true;
                } else {
                    chat.attach(selection);
                }
            }
            Action::Draft(command) if available => {
                self.file_view = false;
                if chat.preview.as_ref().is_some_and(|old| old != &command) {
                    notify = Some("请先关闭已有的预览，避免覆盖修改");
                } else {
                    self.broadcast = false;
                    self.find = false;
                    chat.preview = Some(command.replace("\r\n", "\n"));
                }
            }
            _ => {}
        }
        if let Some(note) = notify {
            self.assistant.chat(&id).notice = Some((note.into(), ctx.input(|i| i.time) + 3.));
        }
    }
}

impl App {
    pub(super) fn assistant_preview(&mut self, ui: &mut Ui, enabled: bool) -> bool {
        let Some(index) = self.current() else {
            return false;
        };
        let Some(chat) = self.assistant.chats.get_mut(&self.active) else {
            return false;
        };
        let Some(command) = chat.preview.as_mut() else {
            return false;
        };
        let tab = &self.tabs[index];
        let ok =
            enabled && !self.broadcast && tab.status == "已连接" && message::can_preview(command);
        let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 108.), Sense::hover());
        let w = r.width();
        let o = r.min;
        ui.painter()
            .rect_filled(r, 0., chrome(ui.visuals().dark_mode));
        let ink = ui.visuals().text_color();
        let color = tint(ui);
        text(
            ui,
            o + vec2(22., 22.),
            Align2::CENTER_CENTER,
            ic::TERMINAL_WINDOW,
            17.,
            color,
        );
        title_text(
            ui,
            xy(o, 38., 4., w - 195., 35.),
            &format!("命令预览   ·   {}", tab.name),
            13.,
            ink,
        );
        let run = control(
            ui,
            xy(o, w - 141., 7., 96., 29.),
            "发送至终端",
            if ok {
                "在当前终端执行预览的内容"
            } else if !message::can_preview(command) {
                "请检查命令是否为空或含有控制字符"
            } else {
                "请连接原终端并关闭广播"
            },
            if ok { Style::Primary } else { Style::Disabled },
            12.5,
        );
        let discard = control(
            ui,
            xy(o, w - 39., 7., 30., 29.),
            ic::X,
            "放弃预览",
            Style::Tool,
            16.,
        );
        let input = r.shrink(11.).with_min_y(r.top() + 43.);
        depth::well(ui, input, ui.visuals().extreme_bg_color, edge(ui));
        let edit = input.shrink2(vec2(9., 6.));
        let mut editor = ui.new_child(
            e::UiBuilder::new()
                .max_rect(edit)
                .id_salt(("preview", &self.active)),
        );
        editor.set_clip_rect(edit.intersect(ui.clip_rect()));
        ScrollArea::vertical().show(&mut editor, |ui| {
            ui.add(
                TextEdit::multiline(command)
                    .desired_width(f32::INFINITY)
                    .desired_rows(3)
                    .font(FontId::monospace(13.))
                    .frame(false),
            );
        });
        if discard.clicked() {
            chat.preview = None;
        } else if ok && run.clicked() && message::can_preview(command) {
            let data = command.lines().collect::<Vec<_>>().join("\r") + "\r";
            chat.preview = None;
            self.input(&data);
        }
        true
    }
}
