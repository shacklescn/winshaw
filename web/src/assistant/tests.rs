use super::message::{blocks, Block};
use super::*;

#[derive(Default, Clone)]
struct Records(std::rc::Rc<std::cell::RefCell<Vec<V>>>);
impl Transport for Records {
    fn send(&mut self, msg: V) {
        self.0.borrow_mut().push(msg);
    }
    fn poll(&mut self) -> Option<V> {
        None
    }
    fn pick(&mut self, _: &str) {}
    fn save(&mut self, _: V) {}
}

#[test]
fn testing_new_settings_is_independent_of_chat_and_ignores_late_responses() {
    use super::settings::ConnectionTest;
    let ctx = Context::default();
    let cc = eframe::CreationContext::_new_kittest(ctx.clone());
    let log = Records::default();
    let mut app = App::new(&cc, Box::new(log.clone()), false);
    app.ready = true;
    app.open(
        "AI 服务",
        json!({"baseUrl":"https://test.example/v1","model":"demo"}),
    );
    app.assistant.chat("one").prompt = "unsent terminal data".into();
    app.assistant.ask("one").unwrap();
    app.start_ai_test();
    let msg = log.0.borrow().last().unwrap().clone();
    assert_eq!(msg["op"], "testAi");
    assert!(!msg.to_string().contains("terminal data"));
    app.reset_ai_test();
    assert_eq!(log.0.borrow().last().unwrap()["op"], "cancelAiTest");
    app.start_ai_test();
    app.receive_ai_test(&json!({"seq":msg["seq"],"ok":true}));
    assert!(matches!(app.assistant.test, ConnectionTest::Running));
    app.dismiss();
    assert!(matches!(app.assistant.test, ConnectionTest::Idle));
    assert!(app.assistant.busy("one"));
    assert_eq!(app.assistant.chat("one").prompt, "unsent terminal data");
}

#[test]
fn reuse_confirmation_identifies_exact_destination() {
    use super::settings::new_origin;
    let old = "https://test.example";
    assert_eq!(new_origin(old, "https://TEST.example:443/v1"), None);
    assert_eq!(
        new_origin(old, "https://test.example:8443/path").as_deref(),
        Some("https://test.example:8443")
    );
    assert_eq!(
        new_origin(old, "https://next.example/v1").as_deref(),
        Some("https://next.example")
    );
}

#[test]
fn preview_only_runs_in_its_original_tab_after_confirmation() {
    let ctx = Context::default();
    let cc = eframe::CreationContext::_new_kittest(ctx.clone());
    let log = Records::default();
    let mut app = App::new(&cc, Box::new(log.clone()), false);
    app.ready = true;
    for id in ["one", "two"] {
        let mut tab = Tab::new(id.into(), id.into(), String::new());
        tab.status = "已连接";
        app.tabs.push(tab);
    }
    app.assistant.chat("one").preview = Some("pwd".into());
    let draw = |app: &mut App, pressed: Option<bool>| {
        let events = pressed
            .into_iter()
            .map(|pressed| e::Event::PointerButton {
                pos: e::pos2(540., 29.),
                button: e::PointerButton::Primary,
                pressed,
                modifiers: Default::default(),
            })
            .collect();
        let raw = e::RawInput {
            screen_rect: Some(Rect::from_min_size(e::Pos2::ZERO, vec2(640., 280.))),
            events,
            ..Default::default()
        };
        let mut shown = false;
        let _ = ctx.run(raw, |ctx| {
            e::CentralPanel::default().show(ctx, |ui| shown = app.assistant_preview(ui, true));
        });
        shown
    };
    app.active = "two".into();
    assert!(!draw(&mut app, None));
    app.active = "one".into();
    log.0.borrow_mut().clear();
    for (broadcast, status) in [(true, "已连接"), (false, "已断开"), (false, "已连接")] {
        app.broadcast = broadcast;
        app.tabs[0].status = status;
        assert!(draw(&mut app, None));
        draw(&mut app, Some(true));
        assert!(log.0.borrow().is_empty());
        draw(&mut app, Some(false));
    }
    assert_eq!(
        *log.0.borrow(),
        [json!({"op":"input","tab":"one","data":"pwd\r"})]
    );
    assert!(!draw(&mut app, None));
    app.assistant.chat("one").prompt = "draft".into();
    app.assistant.ask("one").unwrap();
    app.close("one");
    assert!(!app.assistant.chats.contains_key("one"));
    assert!(app.assistant.pending.is_none());
    assert!(log.0.borrow().iter().any(|m| m["op"] == "cancelAi"));
}

#[test]
fn followups_are_local_and_old_attachments_are_not_resent() {
    let mut ai = Assistant::default();
    let c = ai.chat("one");
    c.prompt = "where?".into();
    c.attach("test-only logs".into());
    let req = ai.ask("one").unwrap();
    assert_eq!(req["context"], "test-only logs");
    ai.chat("two").prompt = "other tab".into();
    assert!(ai.ask("two").is_none());
    ai.receive(&json!({"event":"ai","seq":req["seq"],"text":"disk"}));
    assert_eq!(ai.chat("two").prompt, "other tab");
    assert!(ai.chat("two").history().is_empty());
    let c = ai.chat("one");
    c.prompt = "why?".into();
    let follow = ai.ask("one").unwrap();
    assert_eq!(
        follow["history"],
        json!([{"prompt":"where?","reply":"disk"}])
    );
    assert!(!follow.to_string().contains("test-only logs"));
}

#[test]
fn errors_and_cancellation_keep_draft_and_ignore_late_events() {
    let mut ai = Assistant::default();
    ai.chat("a").prompt = "q".into();
    let r = ai.ask("a").unwrap();
    ai.receive(&json!({"event":"aiPartial","seq":r["seq"],"text":"partial"}));
    assert_eq!(ai.chat("a").partial, "partial");
    assert!(ai.stop("a"));
    ai.receive(&json!({"event":"ai","seq":r["seq"],"text":"late"}));
    assert!(ai.chat("a").turns.is_empty());
    let r = ai.ask("a").unwrap();
    ai.receive(&json!({"event":"error","seq":r["seq"],"message":"oops"}));
    assert_eq!(ai.chat("a").prompt, "q");
    assert_eq!(ai.chat("a").error, "oops");
    assert!(ai.pending.is_none());
}

#[test]
fn shell_fences_are_independent_and_incomplete_code_is_never_a_draft() {
    let reply =
        "示例\n```bash\nls\n```\n```text\noutput\n```\n```sh\npwd\n```\n```shell\nincomplete";
    let cmds: Vec<_> = blocks(reply)
        .into_iter()
        .filter_map(|b| match b {
            Block::Code {
                body, shell: true, ..
            } => Some(body),
            _ => None,
        })
        .collect();
    assert_eq!(cmds, ["ls", "pwd"]);
}

#[test]
fn standalone_questions_stay_out_of_later_followups() {
    let mut ai = Assistant::default();
    for (question, standalone) in [("first", false), ("private", true), ("later", false)] {
        let chat = ai.chat("one");
        chat.standalone = standalone;
        chat.prompt = question.into();
        let r = ai.ask("one").unwrap();
        if standalone {
            assert_eq!(r["history"], json!([]));
        }
        if question == "later" {
            assert_eq!(r["history"], json!([{"prompt":"first","reply":"answer"}]));
        }
        ai.receive(&json!({"event":"ai","seq":r["seq"],"text":"answer"}));
    }
}

#[test]
fn carriage_return_cannot_hide_a_second_command_in_the_preview() {
    let reply = "```sh\necho first\recho hidden\n```";
    assert!(matches!(blocks(reply)[0], Block::Code { shell: false, .. }));
}

#[test]
fn bounded_history_and_context_limits() {
    let mut ai = Assistant::default();
    for n in 0..14 {
        ai.chat("a").prompt = format!("question {n}");
        let r = ai.ask("a").unwrap();
        ai.receive(&json!({"event":"ai","seq":r["seq"],"text":"answer"}));
    }
    assert_eq!(ai.chat("a").turns.len(), 12);
    assert_eq!(ai.chat("a").history().len(), 4);
    ai.chat("a").attach("界".repeat(12001));
    ai.chat("a").prompt = "next".into();
    assert!(ai.ask("a").is_none());
    assert!(!ai.chat("a").error.is_empty());
}

#[test]
fn switching_profiles_restores_isolated_drafts_and_drops_deleted_chats() {
    let ctx = Context::default();
    let cc = eframe::CreationContext::_new_kittest(ctx.clone());
    let log = Records::default();
    let mut app = App::new(&cc, Box::new(log.clone()), false);
    app.ready = true;
    let make = |id: &str| json!({"profileId":id,"model":"same","provider":"compatible","baseUrl":"https://test.example/v1"});
    let switch = |app: &mut App, id: &str, both: bool| {
        let mut next = make(id);
        next["profiles"] = if both {
            json!([make("a"), make("b")])
        } else {
            json!([make(id)])
        };
        app.model_changed(&next);
        app.data = json!({"ai":next});
    };
    switch(&mut app, "a", true);
    let chat = app.assistant.chat("tab");
    chat.prompt = "question".into();
    let req = app.assistant.ask("tab").unwrap();
    app.assistant
        .receive(&json!({"event":"ai","seq":req["seq"],"text":"reply A"}));
    app.assistant.chat("tab").prompt = "draft A".into();
    app.assistant.chat("tab").context = "attachment A".into();
    app.assistant.chat("tab").preview = Some("ls".into());
    app.assistant.ask("tab").unwrap();
    switch(&mut app, "b", true);
    assert!(log.0.borrow().iter().any(|m| m["op"] == "cancelAi"));
    let other = app.assistant.chat("tab");
    assert!(other.context.is_empty() && other.prompt.is_empty() && other.history().is_empty());
    other.prompt = "draft B".into();
    switch(&mut app, "a", true);
    let first = app.assistant.chat("tab");
    assert_eq!(first.prompt, "draft A");
    assert_eq!(first.history()[0]["reply"], "reply A");
    assert_eq!(first.context, "attachment A");
    assert!(first.preview.is_none());
    app.forget_assistant("tab");
    switch(&mut app, "b", true);
    assert!(app.assistant.chat("tab").prompt.is_empty());
    app.assistant.chat("tab").prompt = "draft to drop".into();
    switch(&mut app, "a", false);
    assert!(app.assistant.archived.is_empty());
    switch(&mut app, "b", true);
    assert!(app.assistant.chat("tab").prompt.is_empty());
}
