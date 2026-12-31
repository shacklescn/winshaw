use super::*;
struct NoIo;
impl Transport for NoIo {
    fn send(&mut self, _: V) {}
    fn poll(&mut self) -> Option<V> {
        None
    }
    fn pick(&mut self, _: &str) {}
    fn save(&mut self, _: V) {}
}
fn app(web: bool) -> App {
    let cc = eframe::CreationContext::_new_kittest(Context::default());
    let mut app = App::new(&cc, Box::new(NoIo), web);
    app.ready = true;
    app
}
#[test]
fn checking_updates_is_desktop_only() {
    let mut mac = app(false);
    mac.action("检查更新…");
    assert_eq!(mac.dialog, "软件更新");
    let mut web = app(true);
    web.action("检查更新…");
    assert!(web.dialog.is_empty());
}

#[test]
fn checks_are_quiet_and_defer_to_open_dialogs() {
    let mut app = app(false);
    let ctx = Context::default();
    app.open("新建会话", json!({"label":"work"}));
    app.handle(
        json!({"event":"macUpdate","state":"available","version":"1.0.0"}),
        &ctx,
    );
    app.update_tick(&ctx);
    assert_eq!(app.form["label"], "work");
    app.dismiss();
    app.update_tick(&ctx);
    assert_eq!(app.dialog, "软件更新");
    app.dismiss();
    app.update_tick(&ctx);
    assert!(app.dialog.is_empty());
    app.handle(
        json!({"event":"macUpdate","state":"failed","message":"网络异常"}),
        &ctx,
    );
    assert!(app.dialog.is_empty() && app.alert.is_empty());
}
#[test]
fn active_transfers_prevent_an_automatic_restart() {
    let ctx = Context::default();
    let mut app = app(false);
    app.jobs.push(json!({"id":"job","done":false}));
    app.open("软件更新", V::Null);
    app.handle(json!({"event":"macUpdate","state":"prepared"}), &ctx);
    app.update_tick(&ctx);
    assert_eq!(app.updates.phase, "prepared");
    app.jobs.clear();
    app.install_update();
    assert_eq!(app.updates.phase, "installing");
}

#[test]
fn user_click_downloads_then_installs_only_after_verification() {
    use std::{cell::RefCell, rc::Rc};
    struct Recorder(Rc<RefCell<Vec<String>>>);
    impl Transport for Recorder {
        fn send(&mut self, v: V) {
            if v["op"] == "macUpdate" {
                self.0.borrow_mut().push(t(&v["action"]).into());
            }
        }
        fn poll(&mut self) -> Option<V> {
            None
        }
        fn pick(&mut self, _: &str) {}
        fn save(&mut self, _: V) {}
    }
    let calls = Rc::new(RefCell::new(vec![]));
    let ctx = Context::default();
    let cc = eframe::CreationContext::_new_kittest(ctx.clone());
    let mut app = App::new(&cc, Box::new(Recorder(calls.clone())), false);
    app.ready = true;
    app.update_tick(&ctx);
    app.update_tick(&ctx);
    assert_eq!(*calls.borrow(), ["check"]);
    let available = json!({"event":"macUpdate","state":"available","version":"1.0.0","size":11000000,"notes":"终端与会话更新"});
    app.handle(available, &ctx);
    app.update_tick(&ctx);
    let frame = |app: &mut App, events| {
        ctx.run(
            e::RawInput {
                screen_rect: Some(e::Rect::from_min_size(e::Pos2::ZERO, vec2(1320., 860.))),
                events,
                ..Default::default()
            },
            |ctx| app.dialogs(ctx),
        )
    };
    for _ in 0..3 {
        frame(&mut app, vec![]);
    }
    let output = frame(&mut app, vec![]);
    let pos = output
        .shapes
        .iter()
        .find_map(|shape| match &shape.shape {
            e::Shape::Text(txt) if txt.galley.text() == "更新并重启" => {
                Some(txt.pos + txt.galley.size() * 0.5)
            }
            _ => None,
        })
        .expect("installation action is visible");
    for pressed in [true, false] {
        frame(
            &mut app,
            vec![
                e::Event::PointerMoved(pos),
                e::Event::PointerButton {
                    button: e::PointerButton::Primary,
                    pressed,
                    pos,
                    modifiers: Default::default(),
                },
            ],
        );
    }
    assert_eq!(*calls.borrow(), ["check", "download"]);
    app.handle(
        json!({"event":"macUpdate","state":"downloading","percent":100}),
        &ctx,
    );
    app.update_tick(&ctx);
    assert_eq!(calls.borrow().len(), 2);
    app.handle(json!({"event":"macUpdate","state":"prepared"}), &ctx);
    app.update_tick(&ctx);
    app.update_tick(&ctx);
    assert_eq!(*calls.borrow(), ["check", "download", "install"]);
    let done = ctx.run(Default::default(), |ctx| {
        app.handle(json!({"event":"macUpdate","state":"restarted"}), ctx)
    });
    assert!(done.viewport_output[&e::ViewportId::ROOT]
        .commands
        .iter()
        .any(|c| matches!(c, e::ViewportCommand::Close)));
}

#[test]
fn cancelling_a_check_does_not_immediately_start_it_again() {
    let mut app = app(false);
    let ctx = Context::default();
    app.update_tick(&ctx);
    app.show_update();
    app.dismiss();
    app.update_tick(&ctx);
    assert_ne!(app.updates.phase, "checking");
    app.show_update();
    assert_eq!(app.updates.phase, "checking");
}
