use super::{
    tests::{button, fixture},
    *,
};
use e::pos2;

fn step(app: &mut App, ctx: &Context, events: Vec<Event>) -> e::FullOutput {
    let mut raw = e::RawInput {
        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1150., 680.))),
        events,
        ..Default::default()
    };
    app.terminal_keys(ctx, &mut raw);
    ctx.run(raw, |ctx| {
        app.shortcuts(ctx);
        app.tabs_bar(ctx);
        e::CentralPanel::default().show(ctx, |ui| app.terminal(ui, true));
    })
}

fn six() -> (App, Context) {
    let (mut app, ctx) = fixture();
    for id in ["d", "e", "f"] {
        app.tabs.push(Tab::new(id.into(), id.into(), String::new()));
    }
    step(&mut app, &ctx, vec![]);
    (app, ctx)
}

fn drag(app: &mut App, ctx: &Context, start: Pos2, end: Pos2) -> e::FullOutput {
    step(
        app,
        ctx,
        vec![Event::PointerMoved(start), button(start.x, start.y, true)],
    );
    let held = step(app, ctx, vec![Event::PointerMoved(end)]);
    step(app, ctx, vec![button(end.x, end.y, false)]);
    step(app, ctx, vec![]);
    held
}

fn panes(app: &mut App, ctx: &Context) -> Vec<String> {
    let out = step(app, ctx, vec![]);
    let mut headers: Vec<_> = out
        .shapes
        .iter()
        .filter_map(|shape| match &shape.shape {
            e::Shape::Text(t)
                if t.pos.y > 43. && app.tabs.iter().any(|tab| tab.name == t.galley.text()) =>
            {
                Some((t.pos.y as i32, t.pos.x as i32, t.galley.text().to_owned()))
            }
            _ => None,
        })
        .collect();
    headers.sort();
    headers.into_iter().map(|(_, _, id)| id).collect()
}

#[test]
fn four_edges_can_split_past_four_and_close_only_the_target() {
    let (mut app, ctx) = six();
    let held = drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    assert_eq!(held.platform_output.cursor_icon, e::CursorIcon::Grabbing);
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, pos2(346., 23.), pos2(280., 650.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a", "c"]);
    drag(&mut app, &ctx, pos2(489., 23.), pos2(840., 650.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a", "c", "d"]);
    drag(&mut app, &ctx, pos2(632., 23.), pos2(25., 210.));
    drag(&mut app, &ctx, pos2(775., 23.), pos2(840., 382.));
    assert_eq!(panes(&mut app, &ctx), ["e", "b", "a", "c", "f", "d"]);
    assert_eq!(app.active, "f");
    app.close("f");
    assert_eq!(app.active, "d");
    assert_eq!(panes(&mut app, &ctx), ["e", "b", "a", "c", "d"]);
    assert_eq!(
        app.tabs.iter().map(|t| t.id.as_str()).collect::<String>(),
        "abcde"
    );
}

#[test]
fn active_tab_can_be_split_and_center_drop_regroups_without_disconnect() {
    let (mut app, ctx) = six();
    app.select("a".into());
    app.select("b".into());
    drag(&mut app, &ctx, pos2(203., 23.), pos2(28., 300.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, pos2(346., 23.), pos2(830., 340.));
    assert_eq!(panes(&mut app, &ctx), ["b", "c"]);
    app.select("a".into());
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, pos2(203., 23.), pos2(840., 340.));
    assert!(app.split.is_none());
    assert_eq!(app.active, "b");
    assert_eq!(app.tabs.len(), 6);
}

#[test]
fn tile_rows_columns_merge_and_resize_do_not_change_tab_order() {
    let (mut app, ctx) = six();
    app.action("平铺所有标签");
    assert_eq!(panes(&mut app, &ctx), ["a", "b", "c", "d", "e", "f"]);
    let (rows, cols) = app.tabs[0].parser.screen().size();
    app.action("左右排列");
    step(&mut app, &ctx, vec![]);
    let columns = app.tabs[0].parser.screen().size();
    assert!(columns.0 > rows && columns.1 < cols);
    app.action("上下排列");
    step(&mut app, &ctx, vec![]);
    let stacked = app.tabs[0].parser.screen().size();
    assert!(stacked.0 < rows && stacked.1 > cols);
    app.action("结束分屏");
    app.action("双终端分屏");
    step(&mut app, &ctx, vec![]);
    let before = app.tabs[0].parser.screen().size().1;
    drag(&mut app, &ctx, pos2(575., 150.), pos2(720., 150.));
    assert!(app.tabs[0].parser.screen().size().1 > before);
    app.action("合并所有标签组");
    assert!(app.split.is_none());
    assert_eq!(app.active, "b");
    assert_eq!(
        app.tabs.iter().map(|t| t.id.as_str()).collect::<String>(),
        "abcdef"
    );
}

#[test]
fn pane_title_can_move_without_selecting_text_and_esc_cancels() {
    let (mut app, ctx) = six();
    app.action("双终端分屏");
    step(&mut app, &ctx, vec![]);
    drag(&mut app, &ctx, pos2(820., 64.), pos2(310., 652.));
    assert_eq!(panes(&mut app, &ctx), ["a", "f", "b"]);
    step(&mut app, &ctx, vec![button(340., 23., true)]);
    step(&mut app, &ctx, vec![Event::PointerMoved(pos2(20., 200.))]);
    step(
        &mut app,
        &ctx,
        vec![Event::Key {
            key: Key::Escape,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Default::default(),
        }],
    );
    step(&mut app, &ctx, vec![button(20., 200., false)]);
    assert_eq!(panes(&mut app, &ctx), ["a", "f", "b"]);
    assert!(app.tabs.iter().all(|t| t.anchor.is_none()));
}

#[test]
fn vertical_split_preserves_the_prompt_and_incomplete_utf8() {
    let (mut app, ctx) = six();
    for i in 0..60 {
        app.tabs[1].output(format!("line {i}\r\n").as_bytes());
    }
    app.tabs[1].output(b"test-prompt> \xe4");
    drag(&mut app, &ctx, pos2(60., 23.), pos2(560., 660.));
    app.tabs[1].output(b"\xb8\xad");
    assert!(app.tabs[1]
        .parser
        .screen()
        .contents()
        .ends_with("test-prompt> 中"));
    app.tabs[1].parser.screen_mut().set_scrollback(usize::MAX);
    assert!(app.tabs[1].parser.screen().contents().starts_with("line 0"));
}

use std::{cell::RefCell, rc::Rc};
struct Wire(Rc<RefCell<Vec<V>>>);
impl Transport for Wire {
    fn send(&mut self, v: V) {
        if v["op"] == "input" {
            self.0.borrow_mut().push(v)
        }
    }
    fn poll(&mut self) -> Option<V> {
        None
    }
    fn pick(&mut self, _: &str) {}
    fn save(&mut self, _: V) {}
}

#[test]
fn mouse_reports_target_the_hovered_terminal_while_keys_target_only_the_active_one() {
    let (mut app, ctx) = six();
    let data = Rc::new(RefCell::new(Vec::new()));
    app.io = Box::new(Wire(data.clone()));
    app.action("双终端分屏");
    step(&mut app, &ctx, vec![]);
    app.tabs[0].output(b"\x1b[?1000h\x1b[?1006h");
    step(&mut app, &ctx, vec![Event::PointerMoved(pos2(130., 200.))]);
    step(
        &mut app,
        &ctx,
        vec![
            Event::MouseWheel {
                unit: e::MouseWheelUnit::Point,
                delta: vec2(0., 40.),
                modifiers: Default::default(),
            },
            Event::Text("second".into()),
        ],
    );
    let msgs = data.take();
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0]["tab"], "a");
    assert!(t(&msgs[0]["data"]).starts_with("\x1b[<64;"));
    assert_eq!(msgs[1]["tab"], "b");
    assert_eq!(msgs[1]["data"], "second");
    step(
        &mut app,
        &ctx,
        vec![button(130., 200., true), Event::Text("first".into())],
    );
    let msgs = data.take();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0]["tab"], "a");
    assert_eq!(msgs[0]["data"], "first");
}

#[test]
fn escape_dismissing_tab_menu_never_reaches_the_active_pty() {
    let (mut app, ctx) = six();
    let data = Rc::new(RefCell::new(Vec::new()));
    app.io = Box::new(Wire(data.clone()));
    let pos = pos2(208., 23.);
    for pressed in [true, false] {
        step(
            &mut app,
            &ctx,
            vec![
                Event::PointerMoved(pos),
                Event::PointerButton {
                    pos,
                    button: e::PointerButton::Secondary,
                    pressed,
                    modifiers: Default::default(),
                },
            ],
        );
    }
    step(&mut app, &ctx, vec![]);
    assert!(e::Popup::is_any_open(&ctx));
    let escape = Event::Key {
        key: Key::Escape,
        physical_key: None,
        pressed: true,
        repeat: false,
        modifiers: Default::default(),
    };
    step(&mut app, &ctx, vec![escape.clone()]);
    assert!(!e::Popup::is_any_open(&ctx));
    let leaked = data.take();
    assert!(leaked.is_empty(), "{leaked:?}");
    step(&mut app, &ctx, vec![escape]);
    assert_eq!(data.take()[0]["data"], "\x1b");
}
