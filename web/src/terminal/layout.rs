//! A leaf owns an MRU stack of tab IDs. PTYs and parsers stay in App::tabs.
use super::*;

// Keep only the layout, never a copy of the shell, parser or terminal output.
// Opening or closing tabs invalidates snapshots, as their IDs must remain live.
pub(crate) struct SplitStep {
    layout: Option<Layout>,
    moved: String,
    active: String,
    previous: String,
}

pub(super) enum Return {
    Undo,
    Fold(String),
    All,
}

impl Return {
    fn label(&self) -> &'static str {
        match self {
            Self::Undo => "还原上次分屏",
            Self::Fold(_) => "收起此分区",
            Self::All => "合并所有分屏",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Axis {
    X,
    Y,
}

#[derive(Clone)]
pub(crate) enum Layout {
    Group(Vec<String>),
    Split {
        axis: Axis,
        ratio: f32,
        children: Box<[Layout; 2]>,
    },
}

#[derive(Clone, Copy)]
enum DropZone {
    Edge(Axis, bool), // true inserts before the existing group
    Center,
}

impl DropZone {
    fn at(area: Rect, pos: Pos2) -> Self {
        let offset = (pos - area.center()) / area.size();
        if offset.x.abs().max(offset.y.abs()) < 0.2 {
            Self::Center
        } else if offset.x.abs() > offset.y.abs() {
            Self::Edge(Axis::X, offset.x < 0.)
        } else {
            Self::Edge(Axis::Y, offset.y < 0.)
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::Edge(Axis::X, true) => "向左分屏",
            Self::Edge(Axis::X, false) => "向右分屏",
            Self::Edge(Axis::Y, true) => "向上分屏",
            Self::Edge(Axis::Y, false) => "向下分屏",
            Self::Center => "移入此标签组",
        }
    }
}

impl Layout {
    fn pair(axis: Axis, ratio: f32, a: Self, b: Self) -> Self {
        Self::Split {
            axis,
            ratio,
            children: Box::new([a, b]),
        }
    }

    // Balanced subdivisions keep a long row of terminals equally wide.
    fn grid(tabs: &[Tab], rows: usize) -> Self {
        if tabs.len() == 1 {
            return Self::Group(vec![tabs[0].id.clone()]);
        }
        if rows == 1 {
            let n = tabs.len() / 2;
            return Self::pair(
                Axis::X,
                n as f32 / tabs.len() as f32,
                Self::grid(&tabs[..n], 1),
                Self::grid(&tabs[n..], 1),
            );
        }
        let top = rows / 2;
        let n = (tabs.len() * top).div_ceil(rows);
        Self::pair(
            Axis::Y,
            top as f32 / rows as f32,
            Self::grid(&tabs[..n], top),
            Self::grid(&tabs[n..], rows - top),
        )
    }

    fn find(&mut self, id: &str) -> Option<&mut Self> {
        match self {
            Self::Group(ids) => ids.iter().any(|v| v == id).then_some(self),
            Self::Split { children, .. } => children.iter_mut().find_map(|node| node.find(id)),
        }
    }

    fn first(&self) -> &str {
        match self {
            Self::Group(ids) => ids.last().expect("nonempty group"),
            Self::Split { children, .. } => children[0].first(),
        }
    }

    pub(crate) fn activate(&mut self, old: &str, id: &str) {
        if let Some(Self::Group(ids)) = self.find(id) {
            ids.retain(|v| v != id);
            ids.push(id.into());
        } else if let Some(Self::Group(ids)) = self.find(old) {
            // A new session belongs to the focused group.
            ids.push(id.into());
        }
    }

    // Empty groups disappear and their sibling inherits all available space.
    pub(crate) fn remove(&mut self, id: &str) -> Option<String> {
        match self {
            Self::Group(ids) => {
                let i = ids.iter().position(|v| v == id)?;
                ids.remove(i);
                Some(ids.last().cloned().unwrap_or_default())
            }
            Self::Split { children, .. } => {
                for i in 0..2 {
                    if let Some(next) = children[i].remove(id) {
                        if !next.is_empty() {
                            return Some(next);
                        }
                        *self = std::mem::replace(&mut children[1 - i], Self::Group(Vec::new()));
                        return Some(self.first().to_owned());
                    }
                }
                None
            }
        }
    }

    pub(crate) fn into_split(self) -> Option<Self> {
        matches!(self, Self::Split { .. }).then_some(self)
    }

    // A title represents the whole group. Returning a tab, by contrast,
    // must not move the other tabs stacked behind it.
    fn merge_group(mut self, id: &str, target: Option<&str>) -> Option<Self> {
        let Self::Group(ids) = self.find(id)? else {
            return None;
        };
        let ids = ids.clone();
        let mut sibling = String::new();
        for key in &ids {
            sibling = self.remove(key)?;
        }
        let Self::Group(dest) = self.find(target.unwrap_or(&sibling))? else {
            return None;
        };
        dest.extend(ids);
        Some(self)
    }

    fn dock(mut self, id: &str, target: &str, zone: DropZone) -> Option<Self> {
        if id == target
            && (matches!(zone, DropZone::Center)
                || !matches!(self.find(id), Some(Self::Group(ids)) if ids.len() > 1))
        {
            return None;
        }
        let replacement = self.remove(id)?;
        let dest = self.find(if id == target { &replacement } else { target })?;
        match zone {
            DropZone::Center => {
                if let Self::Group(ids) = dest {
                    ids.push(id.into());
                }
            }
            DropZone::Edge(axis, before) => {
                let mut first = Self::Group(vec![id.into()]);
                if !before {
                    std::mem::swap(dest, &mut first);
                }
                let second = std::mem::replace(dest, Self::Group(Vec::new()));
                *dest = Self::pair(axis, 0.5, first, second);
            }
        }
        Some(self)
    }

    fn frames(&mut self, area: Rect, ui: Option<&Ui>) -> Vec<(String, Rect)> {
        let mut panes = Vec::new();
        self.visit(area, ui, e::Id::new("split-lines"), &mut panes);
        panes
    }

    fn visit(&mut self, area: Rect, ui: Option<&Ui>, id: e::Id, out: &mut Vec<(String, Rect)>) {
        match self {
            Self::Group(ids) => out.push((ids.last().unwrap().clone(), area)),
            Self::Split {
                axis,
                ratio,
                children,
            } => {
                let vertical = matches!(axis, Axis::X);
                let (start, extent, min, resize) = if vertical {
                    (
                        area.left(),
                        area.width(),
                        112.,
                        e::CursorIcon::ResizeHorizontal,
                    )
                } else {
                    (
                        area.top(),
                        area.height(),
                        76.,
                        e::CursorIcon::ResizeVertical,
                    )
                };
                let gap = 6_f32.min(extent.max(0.) * 0.15);
                let cut = |ratio: f32| start + gap * 0.5 + (extent - gap) * ratio;
                let line = |mid: f32| {
                    if vertical {
                        Rect::from_center_size(
                            e::pos2(mid, area.center().y),
                            vec2(gap, area.height()),
                        )
                    } else {
                        Rect::from_center_size(
                            e::pos2(area.center().x, mid),
                            vec2(area.width(), gap),
                        )
                    }
                };
                if let Some(ui) = ui {
                    let r = ui
                        .interact(line(cut(*ratio)), id, Sense::click_and_drag())
                        .on_hover_cursor(resize);
                    if r.double_clicked() {
                        *ratio = 0.5;
                    } else if r.dragged() && extent > gap {
                        let delta = if vertical {
                            r.drag_delta().x
                        } else {
                            r.drag_delta().y
                        };
                        let limit = (min / (extent - gap)).min(0.5);
                        *ratio = (*ratio + delta / (extent - gap)).clamp(limit, 1. - limit);
                    }
                    let rect = line(cut(*ratio));
                    let highlight = r.hovered() || r.dragged();
                    let p = ui.painter_at(rect);
                    p.rect_filled(rect, 0., Color::from_rgb(36, 43, 54));
                    let grip = if vertical {
                        vec2(2., 32.)
                    } else {
                        vec2(32., 2.)
                    };
                    p.rect_filled(
                        if highlight {
                            rect
                        } else {
                            Rect::from_center_size(rect.center(), grip)
                        },
                        2.,
                        if highlight {
                            Color::from_rgb(75, 148, 255)
                        } else {
                            Color::from_gray(122)
                        },
                    );
                }
                let bar = line(cut(*ratio));
                let (a, b) = if vertical {
                    (area.with_max_x(bar.left()), area.with_min_x(bar.right()))
                } else {
                    (area.with_max_y(bar.top()), area.with_min_y(bar.bottom()))
                };
                children[0].visit(a, ui, id.with(0), out);
                children[1].visit(b, ui, id.with(1), out);
            }
        }
    }
}

impl App {
    fn single_group(&self) -> Layout {
        let mut ids: Vec<_> = self.tabs.iter().map(|tab| tab.id.clone()).collect();
        for key in [&self.previous, &self.active] {
            if let Some(i) = ids.iter().position(|id| id == key) {
                ids[i..].rotate_left(1);
            }
        }
        Layout::Group(ids)
    }

    pub(crate) fn arrange(&mut self, name: &str) {
        let n = self.tabs.len();
        if n < 2 {
            return;
        }
        self.file_view = false;
        self.drag = None;
        self.split_history.clear();
        self.split = match name {
            "结束分屏" | "合并所有标签组" => None,
            "双终端分屏" if self.split.is_some() => None,
            "双终端分屏" => {
                let other = self.tabs.iter().find(|t| t.id != self.active).unwrap();
                self.single_group().dock(
                    &other.id,
                    &self.active,
                    DropZone::Edge(Axis::X, self.tabs[0].id == other.id),
                )
            }
            "左右排列" => Some(Layout::grid(&self.tabs, 1)),
            "上下排列" => Some(Layout::grid(&self.tabs, n)),
            "平铺所有标签" => Some(Layout::grid(
                &self.tabs,
                n.div_ceil((n as f32).sqrt().ceil() as usize),
            )),
            _ => return,
        };
    }

    fn return_action(&self, pane: Option<&str>) -> Return {
        match (pane, self.split_history.back()) {
            (None, None) => Return::All,
            (Some(id), step) if step.is_none_or(|last| last.moved != id) => {
                Return::Fold(id.to_owned())
            }
            _ => Return::Undo,
        }
    }

    fn restore_split(&mut self, ui: &Ui, action: Return) {
        match action {
            Return::Undo => {
                let Some(step) = self.split_history.pop_back() else {
                    return;
                };
                self.split = step.layout;
                self.select(step.active);
                self.previous = step.previous;
            }
            Return::Fold(id) => {
                let Some(group) = self.split.clone().and_then(|l| l.merge_group(&id, None)) else {
                    return;
                };
                self.split_history.clear();
                self.split = group.into_split();
                self.select(id);
            }
            Return::All => self.arrange("合并所有标签组"),
        }
        self.drag = None;
        ui.memory_mut(|m| m.stop_text_input());
        ui.ctx().request_repaint();
    }

    pub(super) fn rail_drop(&self, ui: &Ui, area: Rect, button: Rect) -> Option<Return> {
        let drag = self.drag.as_ref()?;
        if self.split.is_none()
            || self.file_view
            || !self.dialog.is_empty()
            || !self.prompts.is_empty()
            || !self.alert.is_empty()
            || e::Popup::is_any_open(ui.ctx())
        {
            return None;
        }
        let pos = ui.input(|i| {
            if i.focused && (i.pointer.primary_down() || i.pointer.primary_released()) {
                i.pointer.interact_pos()
            } else {
                None
            }
        })?;
        if !area.contains(pos)
            || pos.distance(drag.origin) <= ui.ctx().options(|o| o.input_options.max_click_dist)
        {
            return None;
        }
        // Keep horizontal sorting for drags which started on the tab rail.
        if drag.grab_x.is_none() {
            Some(self.return_action(Some(&drag.id)))
        } else if button.contains(pos) {
            Some(self.return_action(None))
        } else {
            None
        }
    }

    pub(super) fn restore_control(
        &mut self,
        ui: &mut Ui,
        area: Rect,
        button: Rect,
        returning: Option<Return>,
    ) {
        if let Some(action) = returning {
            ui.ctx().set_cursor_icon(e::CursorIcon::Grabbing);
            let face = area.shrink2(vec2(6., 4.));
            depth::gradient(ui, face, 8, Color::from_rgb(55, 134, 247), BLUE);
            depth::rim(ui, face, 8, BLUE);
            ui.painter().text(
                face.center(),
                e::Align2::CENTER_CENTER,
                format!("{}   松开{}", ic::ARROW_U_UP_LEFT, action.label()),
                FontId::proportional(14.),
                Color::WHITE,
            );
            if ui.input(|i| i.pointer.primary_released()) {
                self.restore_split(ui, action);
            }
            return;
        }
        let undo = !self.split_history.is_empty();
        let (icon, label, tip) = if undo {
            (
                ic::ARROW_U_UP_LEFT,
                "还原分屏",
                "还原上一步布局 · 也可以将分区标题拖回标签栏",
            )
        } else {
            (
                ic::STACK,
                "合并分屏",
                "合并所有标签组 · 将分区标题拖回标签栏可收起单个分区",
            )
        };
        if control(
            ui,
            button,
            &format!("{icon}  {label}"),
            tip,
            Style::Outline,
            12.5,
        )
        .clicked()
        {
            self.restore_split(ui, self.return_action(None));
        }
    }

    fn dock_tab(&mut self, ui: &Ui, area: Rect, panes: &[(String, Rect)]) {
        let Some(drag) = &self.drag else { return };
        let Some(pos) = ui.input(|i| i.pointer.interact_pos()) else {
            return;
        };
        if pos.distance(drag.origin) <= ui.ctx().options(|o| o.input_options.max_click_dist) {
            return;
        }
        let Some((target, rect)) = panes.iter().find(|(_, r)| r.contains(pos)) else {
            return;
        };
        let zone = DropZone::at(*rect, pos);
        let id = drag.id.clone();
        let title = drag.grab_x.is_none();
        let on_title = pos.y < rect.top() + PANE_TITLE_HEIGHT;
        if title && id == *target && on_title {
            return;
        }
        if !title && self.split.is_some() && id == *target && matches!(zone, DropZone::Center) {
            let action = self.return_action(Some(&id));
            if ui.input(|i| i.pointer.primary_released()) {
                self.restore_split(ui, action);
            } else {
                preview(ui, *rect, action.label(), true);
            }
            return;
        }
        let layout = self.split.clone().unwrap_or_else(|| self.single_group());
        let merge = title && id != *target && (matches!(zone, DropZone::Center) || on_title);
        let proposal = if merge {
            layout.merge_group(&id, Some(target))
        } else {
            layout.dock(&id, target, zone)
        };
        let Some(mut proposal) = proposal else {
            let tip = if self.tabs.len() < 2 {
                "请先打开另一个终端"
            } else if matches!(zone, DropZone::Center) {
                "拖到边缘分屏"
            } else {
                "请拖到其他终端"
            };
            preview(ui, *rect, tip, false);
            return;
        };
        if ui.input(|i| i.pointer.primary_released()) {
            if matches!(proposal, Layout::Split { .. })
                && !merge
                && !matches!(zone, DropZone::Center)
            {
                if self.split_history.len() >= 64 {
                    self.split_history.pop_front();
                }
                self.split_history.push_back(SplitStep {
                    layout: self.split.take(),
                    active: self.active.clone(),
                    previous: self.previous.clone(),
                    moved: id.clone(),
                });
            } else {
                self.split_history.clear();
            }
            self.split = proposal.into_split();
            self.select(id);
            ui.memory_mut(|m| m.stop_text_input());
            ui.ctx().request_repaint();
        } else if let Some((_, rect)) = proposal
            .frames(area, None)
            .into_iter()
            .find(|(key, _)| key == &id)
        {
            preview(
                ui,
                rect,
                if merge {
                    "合并两个分区"
                } else {
                    zone.label()
                },
                true,
            );
        }
    }

    pub(super) fn draw_layout(&mut self, ui: &mut Ui, area: Rect, enabled: bool) {
        if self.current().is_none() {
            return;
        }
        let panes = if let Some(layout) = &mut self.split {
            layout.frames(area, Some(ui))
        } else {
            vec![(self.active.clone(), area)]
        };
        // Establish focus before any of the panes consume this frame's keys.
        if enabled && self.split.is_some() && ui.input(|i| i.pointer.any_pressed()) {
            if let Some((id, _)) = panes
                .iter()
                .find(|(_, rect)| ui.rect_contains_pointer(*rect))
            {
                self.select(id.clone());
                ui.memory_mut(|m| m.stop_text_input());
            }
        }
        for (pos, (id, rect)) in panes.iter().enumerate() {
            if let Some(index) = self.tabs.iter().position(|t| &t.id == id) {
                self.draw(ui, index, *rect, enabled, pos + 1);
            }
        }
        if enabled && ui.input(|i| i.focused) && !e::Popup::is_any_open(ui.ctx()) {
            self.dock_tab(ui, area, &panes);
        }
        if !enabled || ui.input(|i| !i.pointer.primary_down() || !i.focused) {
            self.drag = None;
        }
    }
}

fn preview(ui: &Ui, area: Rect, label: &str, valid: bool) {
    let p = ui.painter_at(area);
    ui.ctx().set_cursor_icon(if valid {
        e::CursorIcon::Grabbing
    } else {
        e::CursorIcon::NotAllowed
    });
    if valid {
        let face = area.shrink(3.);
        p.rect_filled(face, 7., Color::from_rgba_unmultiplied(40, 126, 249, 58));
        p.rect_stroke(
            face,
            7.,
            Stroke::new(2., Color::from_rgb(100, 177, 255)),
            e::StrokeKind::Inside,
        );
    }
    let chip = Rect::from_center_size(
        area.center(),
        vec2(label.chars().count() as f32 * 14. + 24., 32.),
    );
    p.add(depth::shadow(true, 3, 9, 65).as_shape(chip, 8));
    p.rect_filled(
        chip,
        8.,
        if valid {
            BLUE
        } else {
            Color::from_rgb(55, 65, 82)
        },
    );
    p.rect_stroke(
        chip,
        8.,
        Stroke::new(1., Color::from_white_alpha(76)),
        e::StrokeKind::Inside,
    );
    p.text(
        area.center(),
        e::Align2::CENTER_CENTER,
        label,
        FontId::proportional(13.5),
        Color::WHITE,
    );
}

impl Layout {
    pub(super) fn numbers<'a>(&'a self, number: &mut usize, out: &mut HashMap<&'a str, usize>) {
        match self {
            Self::Group(ids) => {
                *number += 1;
                for id in ids {
                    out.insert(id, *number);
                }
            }
            Self::Split { children, .. } => {
                for child in children.iter() {
                    child.numbers(number, out);
                }
            }
        }
    }
}

impl Tab {
    pub(super) fn resize(&mut self, rows: u16, cols: u16) {
        self.clear_selection();
        let screen = self.parser.screen_mut();
        // vt100 truncates bottom rows on shrink. Push the old top into history
        // first so the prompt survives a vertical split. A separate parser
        // keeps incomplete UTF-8 and control sequences in the live stream intact.
        let shift = (screen.cursor_position().0 + 1).saturating_sub(rows);
        if shift > 0 && !screen.alternate_screen() {
            let mut scroll = Parser::new(2, 2, 0);
            std::mem::swap(screen, scroll.screen_mut());
            scroll.process(format!("\x1b[{shift}S").as_bytes());
            std::mem::swap(screen, scroll.screen_mut());
        }
        screen.set_size(rows, cols);
    }
}
