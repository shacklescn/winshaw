use crate::*;
use e::{
    pos2, Event, FullOutput,
    PointerButton::{self, Primary, Secondary},
    Pos2,
};

struct NoIo;
impl Transport for NoIo {
    fn send(&mut self, _: V) {}
    fn poll(&mut self) -> Option<V> {
        None
    }
    fn pick(&mut self, _: &str) {}
    fn save(&mut self, _: V) {}
}

fn fixture() -> (App, Context) {
    let ctx = Context::default();
    let cc = eframe::CreationContext::_new_kittest(ctx.clone());
    let mut app = App::new(&cc, Box::new(NoIo), false);
    app.ready = true;
    app.data = json!({"state":{"groups":["开发测试","生产"], "sessions":[], "settings":{}}});
    frame(&mut app, &ctx, vec![]);
    (app, ctx)
}
fn frame(app: &mut App, ctx: &Context, events: Vec<Event>) -> FullOutput {
    ctx.run(
        e::RawInput {
            screen_rect: Some(e::Rect::from_min_size(Pos2::ZERO, vec2(1300., 828.))),
            events,
            ..Default::default()
        },
        |ctx| {
            app.shortcuts(ctx);
            app.top(ctx);
            app.sidebar(ctx);
        },
    )
}
fn click(app: &mut App, ctx: &Context, pos: Pos2, button: PointerButton) -> FullOutput {
    for pressed in [true, false] {
        frame(
            app,
            ctx,
            vec![
                Event::PointerMoved(pos),
                Event::PointerButton {
                    pos,
                    button,
                    pressed,
                    modifiers: Default::default(),
                },
            ],
        );
    }
    frame(app, ctx, vec![])
}
fn label(out: &FullOutput, name: &str) -> Option<Pos2> {
    out.shapes.iter().find_map(|s| match &s.shape {
        e::Shape::Text(text) if text.galley.text() == name => {
            Some(text.pos + text.galley.size() * 0.5)
        }
        _ => None,
    })
}

#[test]
fn group_actions_stay_next_to_the_selected_folder() {
    for title in ["新建会话", "重命名分组", "移除分组，保留会话"] {
        let (mut app, ctx) = fixture();
        let initial = frame(&mut app, &ctx, vec![]);
        let open = click(
            &mut app,
            &ctx,
            label(&initial, "所有会话").unwrap(),
            Primary,
        );
        let position = label(&open, "生产").unwrap();
        let out = click(&mut app, &ctx, position, Secondary);
        let target = label(&out, title).unwrap();
        assert!(target.x > 240., "menu covered the folder at {target:?}");
        click(&mut app, &ctx, target, Primary);
        assert!(!e::Popup::is_any_open(&ctx));
        assert!(app.expanded_groups.is_empty());
        match title {
            "新建会话" => assert_eq!(app.form["group"], "生产"),
            "重命名分组" => assert_eq!(app.form["name"], "生产"),
            _ => {
                assert_eq!(app.dialog, "确认操作");
                assert_eq!(app.form["name"], "生产");
                assert_eq!(app.form["op"], "deleteGroup");
            }
        }
    }
}

#[test]
fn root_and_blank_area_only_offer_creation() {
    for y in [287., 620.] {
        let (mut app, ctx) = fixture();
        let out = click(&mut app, &ctx, pos2(75., y), Secondary);
        assert!(label(&out, "重命名分组").is_none());
        assert!(label(&out, "移除分组，保留会话").is_none());
        click(&mut app, &ctx, label(&out, "新建分组").unwrap(), Primary);
        assert_eq!(app.dialog, "新建分组");
        assert!(!app.expanded);
    }
}

#[test]
fn hover_only_switches_an_open_application_menu() {
    let (mut app, ctx) = fixture();
    let tools = pos2(161., 74.);
    frame(&mut app, &ctx, vec![Event::PointerMoved(tools)]);
    assert!(!e::Popup::is_any_open(&ctx));
    let file = click(&mut app, &ctx, pos2(32., 74.), Primary);
    assert!(label(&file, "导入会话").is_some());
    frame(&mut app, &ctx, vec![Event::PointerMoved(tools)]);
    let out = frame(&mut app, &ctx, vec![]);
    assert!(label(&out, "导入会话").is_none());
    let settings = label(&out, "终端设置…").unwrap();
    click(&mut app, &ctx, settings, Primary);
    assert_eq!(app.dialog, "偏好设置");
    assert!(!e::Popup::is_any_open(&ctx));
}

#[test]
fn disabled_commands_and_escape_keep_the_underlying_view() {
    let (mut app, ctx) = fixture();
    app.focus = true;
    let out = click(&mut app, &ctx, pos2(204., 74.), Primary);
    click(&mut app, &ctx, label(&out, "复制会话").unwrap(), Primary);
    assert!(app.tabs.is_empty());
    assert!(e::Popup::is_any_open(&ctx));
    frame(
        &mut app,
        &ctx,
        vec![Event::Key {
            key: e::Key::Escape,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Default::default(),
        }],
    );
    assert!(app.focus);
    assert!(!e::Popup::is_any_open(&ctx));
}

#[test]
fn file_menu_shortcut_and_label_open_the_same_action() {
    let (mut app, ctx) = fixture();
    for name in ["⌘N", "新建会话"] {
        let out = click(&mut app, &ctx, pos2(32., 74.), Primary);
        click(&mut app, &ctx, label(&out, name).unwrap(), Primary);
        assert_eq!(app.dialog, "新建会话");
        assert_eq!(app.form["group"], "");
        app.dismiss();
    }
}

#[test]
fn tools_menu_names_the_action_that_merges_a_tiled_layout() {
    let (mut app, ctx) = fixture();
    for _ in 0..3 {
        app.connect(&V::Null, None);
    }
    app.action("平铺所有标签");
    assert!(app.split.is_some());
    let tools = click(&mut app, &ctx, e::pos2(161., 74.), Primary);
    let end = label(&tools, "结束分屏").expect("the split action must describe the current layout");
    click(&mut app, &ctx, end, Primary);
    assert!(app.split.is_none());
    assert_eq!(app.tabs.len(), 3);
}

#[test]
fn session_tree_starts_collapsed_and_search_only_opens_matches_temporarily() {
    let (mut app, ctx) = fixture();
    app.data["state"]["sessions"] = json!([
        {"id":"dev","name":"alpha","group":"开发测试","host":"dev.test","username":"dev"},
        {"id":"prod","name":"beta","group":"生产","host":"prod.test","username":"ops"},
        {"id":"other","name":"root-entry","group":"","host":"local.test","username":"dev"}
    ]);
    let initial = frame(&mut app, &ctx, vec![]);
    assert!(label(&initial, "开发测试").is_none());
    assert!(label(&initial, "root-entry").is_none());
    app.search = "PROD.TEST".into();
    let found = frame(&mut app, &ctx, vec![]);
    assert!(label(&found, "beta").is_some());
    assert!(label(&found, "alpha").is_none());
    app.search.clear();
    let root = frame(&mut app, &ctx, vec![]);
    assert!(label(&root, "生产").is_none());
    let open = click(&mut app, &ctx, label(&root, "所有会话").unwrap(), Primary);
    assert!(label(&open, "root-entry").is_some());
    assert!(label(&open, "alpha").is_none() && label(&open, "beta").is_none());
    let dev = click(&mut app, &ctx, label(&open, "开发测试").unwrap(), Primary);
    assert!(label(&dev, "alpha").is_some());
    app.search = "beta".into();
    frame(&mut app, &ctx, vec![]);
    app.search.clear();
    let restored = frame(&mut app, &ctx, vec![]);
    assert!(label(&restored, "alpha").is_some() && label(&restored, "beta").is_none());
    app.action("会话管理器");
    app.action("会话管理器");
    let reopened = frame(&mut app, &ctx, vec![]);
    assert!(label(&reopened, "开发测试").is_none());
    let groups = click(
        &mut app,
        &ctx,
        label(&reopened, "所有会话").unwrap(),
        Primary,
    );
    assert!(label(&groups, "开发测试").is_some() && label(&groups, "alpha").is_none());
}
