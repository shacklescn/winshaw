//! A leaf owns an MRU stack of tab IDs. PTYs and parsers stay in App::tabs.
use super::*;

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
        let proposal = self
            .split
            .clone()
            .unwrap_or_else(|| self.single_group())
            .dock(&id, target, zone);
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
            self.split = proposal.into_split();
            self.select(id);
            ui.memory_mut(|m| m.stop_text_input());
            ui.ctx().request_repaint();
        } else if let Some((_, rect)) = proposal
            .frames(area, None)
            .into_iter()
            .find(|(key, _)| key == &id)
        {
            preview(ui, rect, zone.label(), true);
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
