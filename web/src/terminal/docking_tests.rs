use super::{
    tests::{button, fixture, wheel},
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
fn held_wheel_stays_in_the_original_pane_until_release() {
    let (mut app, ctx) = six();
    let data = Rc::new(RefCell::new(Vec::new()));
    app.io = Box::new(Wire(data.clone()));
    app.action("双终端分屏");
    step(&mut app, &ctx, vec![]);
    for tab in &mut app.tabs[..2] {
        tab.output(&b"log\r\n".repeat(100));
    }
    app.tabs[1].output(b"\x1b[?1000h\x1b[?1006h");
    step(&mut app, &ctx, vec![button(150., 400., true)]);
    step(&mut app, &ctx, vec![Event::PointerGone]);
    step(
        &mut app,
        &ctx,
        vec![Event::PointerMoved(pos2(800., 300.)), wheel(1.)],
    );
    assert_eq!(app.tabs[0].parser.screen().scrollback(), 1);
    assert_eq!(app.tabs[1].parser.screen().scrollback(), 0);
    assert!(data.borrow().is_empty());
    step(&mut app, &ctx, vec![button(800., 300., false)]);
    step(&mut app, &ctx, vec![wheel(1.)]);
    assert_eq!(app.tabs[0].parser.screen().scrollback(), 1);
    let sent = data.take();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["tab"], "b");
    assert!(t(&sent[0]["data"]).starts_with("\x1b[<64;"));
}

#[test]
fn held_wheel_uses_local_history_during_selection_even_with_mouse_reporting() {
    let (mut app, ctx) = six();
    let data = Rc::new(RefCell::new(Vec::new()));
    app.io = Box::new(Wire(data.clone()));
    app.tabs[1].output(&b"log\r\n".repeat(100));
    app.tabs[1].output(b"\x1b[?1000h\x1b[?1006h");
    step(&mut app, &ctx, vec![button(120., 400., true)]);
    step(&mut app, &ctx, vec![wheel(1.)]);
    step(&mut app, &ctx, vec![wheel(1.), button(120., 400., false)]);
    assert_eq!(app.tabs[1].parser.screen().scrollback(), 2);
    assert!(data.borrow().is_empty());
    step(&mut app, &ctx, vec![wheel(-1.)]);
    let sent = data.take();
    assert_eq!(sent.len(), 1);
    assert!(t(&sent[0]["data"]).starts_with("\x1b[<65;"));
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

#[test]
fn returning_the_pane_to_the_rail_undoes_one_split_including_its_original_group() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    drag(&mut app, &ctx, pos2(575., 120.), pos2(700., 120.));
    let size = app.tabs[1].parser.screen().size();
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    // c was in b's group, but is split off underneath a.
    drag(&mut app, &ctx, pos2(346., 23.), pos2(900., 650.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a", "c"]);
    drag(&mut app, &ctx, pos2(830., 378.), pos2(300., 23.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    assert_eq!(app.tabs[1].parser.screen().size(), size);
    assert_eq!(app.active, "a");
    app.select("c".into());
    assert_eq!(panes(&mut app, &ctx), ["c", "a"]);
    drag(&mut app, &ctx, pos2(830., 64.), pos2(42., 23.));
    assert!(app.split.is_none());
    assert_eq!(app.active, "b");
    assert_eq!(
        app.tabs.iter().map(|t| t.id.as_str()).collect::<String>(),
        "abcdef"
    );
}

#[test]
fn returning_a_relocated_pane_restores_its_position_and_size() {
    let (mut app, ctx) = six();
    app.action("平铺所有标签");
    step(&mut app, &ctx, vec![]);
    let size = app.tabs[2].parser.screen().size();
    drag(&mut app, &ctx, pos2(346., 23.), pos2(20., 180.));
    assert_ne!(panes(&mut app, &ctx), ["a", "b", "c", "d", "e", "f"]);
    drag(&mut app, &ctx, pos2(73., 64.), pos2(940., 16.));
    assert_eq!(panes(&mut app, &ctx), ["a", "b", "c", "d", "e", "f"]);
    assert_eq!(app.tabs[2].parser.screen().size(), size);
}

#[test]
fn dragging_a_title_into_the_other_pane_merges_its_hidden_tabs_too() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, pos2(260., 64.), pos2(860., 355.));
    assert!(app.split.is_none());
    assert_eq!(app.active, "b");
    assert_eq!(app.tabs.len(), 6);
}

#[test]
fn a_tab_dragged_to_its_own_pane_center_returns_without_reordering() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    drag(&mut app, &ctx, pos2(60., 23.), pos2(870., 333.));
    assert!(app.split.is_none());
    assert_eq!(app.tabs[0].id, "a");
    assert_eq!(app.active, "b");
}

#[test]
fn returning_after_a_session_change_never_revives_a_closed_tab() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    app.close("b");
    app.connect(&V::Null, None);
    let fresh = app.active.clone();
    step(&mut app, &ctx, vec![]);
    drag(&mut app, &ctx, pos2(840., 64.), pos2(360., 23.));
    assert!(app.split.is_none());
    assert_eq!(app.active, fresh);
    assert!(app.current().is_some());
    assert_eq!(app.tabs.len(), 6);
}

#[test]
fn restore_control_keeps_the_rail_available_for_horizontal_reordering() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    drag(&mut app, &ctx, pos2(346., 23.), pos2(26., 23.));
    assert_eq!(app.tabs[0].id, "c");
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    let out = step(&mut app, &ctx, vec![]);
    let restore = out
        .shapes
        .iter()
        .find_map(|s| match &s.shape {
            e::Shape::Text(t) if t.pos.y < 43. && t.galley.text().contains("还原") => {
                Some(t.pos + t.galley.size() * 0.5)
            }
            _ => None,
        })
        .expect("restore action on the tab rail");
    for pressed in [true, false] {
        step(
            &mut app,
            &ctx,
            vec![
                Event::PointerMoved(restore),
                button(restore.x, restore.y, pressed),
            ],
        );
    }
    assert!(app.split.is_none());
    assert_eq!(app.tabs[0].id, "c");
}

#[test]
fn dragging_along_the_title_is_safe_and_releasing_on_another_title_merges() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    drag(&mut app, &ctx, pos2(200., 64.), pos2(230., 64.));
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, pos2(200., 64.), pos2(830., 64.));
    assert!(app.split.is_none());
    assert_eq!(app.tabs.len(), 6);
    assert_eq!(app.active, "b");
}

#[test]
fn cancelling_a_return_does_not_consume_the_last_split() {
    let (mut app, ctx) = six();
    drag(&mut app, &ctx, pos2(60., 23.), pos2(1120., 320.));
    let start = pos2(830., 64.);
    let end = pos2(203., 23.);
    step(
        &mut app,
        &ctx,
        vec![Event::PointerMoved(start), button(start.x, start.y, true)],
    );
    let held = step(&mut app, &ctx, vec![Event::PointerMoved(end)]);
    assert!(held.shapes.iter().any(
        |s| matches!(&s.shape,e::Shape::Text(t) if t.galley.text().contains("松开还原上次分屏"))
    ));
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
    step(&mut app, &ctx, vec![button(end.x, end.y, false)]);
    assert_eq!(panes(&mut app, &ctx), ["b", "a"]);
    drag(&mut app, &ctx, start, end);
    assert!(app.split.is_none());
    assert_eq!(app.active, "b");
}
