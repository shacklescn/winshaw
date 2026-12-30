//! The main menu bar and session tree share the same surfaces and hit targets.
use super::*;
use e::{Align2, Popup, Rect, Response};

mod application;
#[cfg(test)]
mod tests;

const ROW: f32 = 31.;
const DIVIDER: f32 = 10.;
const PADDING: f32 = 6.;

pub(super) fn active_ink(ui: &Ui) -> Color {
    if ui.visuals().dark_mode {
        Color::from_rgb(193, 219, 255)
    } else {
        tint(ui)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Item<A> {
    action: A,
    label: &'static str,
    icon: &'static str,
    enabled: bool,
    separator: bool,
    shortcut: &'static str,
    destructive: bool,
}

impl<A> Item<A> {
    pub(super) const fn new(action: A, label: &'static str, icon: &'static str) -> Self {
        Self {
            action,
            label,
            icon,
            enabled: true,
            separator: false,
            shortcut: "",
            destructive: false,
        }
    }
    pub(super) fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }
    pub(super) const fn group(mut self) -> Self {
        self.separator = true;
        self
    }
    pub(super) const fn shortcut(mut self, shortcut: &'static str) -> Self {
        self.shortcut = shortcut;
        self
    }
    pub(super) const fn destructive(mut self) -> Self {
        self.destructive = true;
        self
    }

    fn clicked(&self, ui: &mut Ui) -> bool {
        if self.separator {
            let r = bar(ui, DIVIDER);
            divider(ui, r);
        }
        let sense = if self.enabled {
            e::Sense::click()
        } else {
            e::Sense::hover()
        };
        let (rect, response) = ui.allocate_exact_size(vec2(ui.available_width(), ROW), sense);
        response.widget_info(|| {
            e::WidgetInfo::labeled(e::WidgetType::Button, self.enabled, self.label)
        });
        let highlight = self.enabled && (response.hovered() || response.has_focus());
        let muted = muted(ui);
        let danger = if ui.visuals().dark_mode {
            Color::from_rgb(255, 138, 137)
        } else {
            Color::from_rgb(188, 47, 53)
        };
        let (ink, icon) = if !self.enabled {
            let disabled = muted.lerp_to_gamma(ui.visuals().window_fill, 0.45);
            (disabled, disabled)
        } else if self.destructive {
            (danger, danger)
        } else if highlight {
            (active_ink(ui), active_ink(ui))
        } else {
            (ui.visuals().text_color(), muted)
        };
        if highlight {
            let face = rect.shrink2(vec2(0., 1.));
            if self.destructive {
                let base = ui.visuals().window_fill;
                depth::gradient(
                    ui,
                    face,
                    7,
                    base.lerp_to_gamma(danger, 0.06),
                    base.lerp_to_gamma(danger, 0.15),
                );
                depth::rim(ui, face, 7, base.lerp_to_gamma(danger, 0.25));
            } else {
                depth::button(ui, face, Style::On, &response);
            }
            if response.hovered() {
                ui.ctx().set_cursor_icon(e::CursorIcon::PointingHand);
            }
        }
        text(
            ui,
            rect.left_center() + vec2(18., 0.),
            e::Align2::CENTER_CENTER,
            self.icon,
            16.,
            icon,
        );
        single_line(
            ui,
            rect.with_min_x(rect.left() + 36.)
                .with_max_x(rect.right() - if self.shortcut.is_empty() { 6. } else { 56. }),
            self.label,
            13.5,
            ink,
            false,
        );
        if !self.shortcut.is_empty() {
            let cap = Rect::from_center_size(rect.right_center() - vec2(26., 0.), vec2(36., 19.));
            let base = ui.visuals().window_fill;
            if self.enabled {
                depth::gradient(
                    ui,
                    cap,
                    5,
                    base.lerp_to_gamma(Color::WHITE, 0.06),
                    base.lerp_to_gamma(edge(ui), 0.35),
                );
                depth::rim(ui, cap, 5, edge(ui));
            }
            text(
                ui,
                cap.center(),
                Align2::CENTER_CENTER,
                self.shortcut,
                12.,
                icon,
            );
        }
        self.enabled && response.clicked()
    }
}

pub(super) fn show<A: Copy>(
    target: &e::Response,
    id: e::Id,
    anchor: e::PopupAnchor,
    items: &[Item<A>],
) -> Option<A> {
    if !target.secondary_clicked() && !e::Popup::is_id_open(&target.ctx, id) {
        return None;
    }
    popup(
        Popup::context_menu(target).id(id).anchor(anchor),
        190.,
        items,
    )
}

fn divider(ui: &Ui, r: Rect) {
    let line = (r.left() + 9.)..=(r.right() - 9.);
    let y = r.center().y;
    ui.painter().hline(
        line.clone(),
        y,
        Stroke::new(1., edge(ui).gamma_multiply(0.75)),
    );
    ui.painter().hline(
        line,
        y + 1.,
        Stroke::new(
            1.,
            Color::from_white_alpha(if ui.visuals().dark_mode { 14 } else { 230 }),
        ),
    );
}

fn popup<A: Copy>(popup: Popup<'_>, width: f32, items: &[Item<A>]) -> Option<A> {
    popup
        .gap(4.)
        .width(width + 2. * PADDING)
        .frame(Frame::new().inner_margin(PADDING))
        .close_behavior(e::PopupCloseBehavior::CloseOnClickOutside)
        .show(|ui| {
            ui.set_width(width);
            ui.spacing_mut().item_spacing = vec2(0., 0.);
            let height = ROW * items.len() as f32
                + DIVIDER * items.iter().filter(|i| i.separator).count() as f32;
            let panel =
                Rect::from_min_size(ui.next_widget_position(), vec2(width, height)).expand(PADDING);
            let dark = ui.visuals().dark_mode;
            let (top, bottom) = if dark {
                (Color::from_rgb(55, 63, 75), Color::from_rgb(37, 43, 52))
            } else {
                (Color::WHITE, Color::from_rgb(237, 242, 250))
            };
            ui.painter()
                .add(depth::shadow(dark, 9, 25, 49).as_shape(panel, 12));
            ui.painter()
                .add(depth::shadow(dark, 2, 5, 34).as_shape(panel, 12));
            depth::gradient(ui, panel, 12, top, bottom);
            depth::rim(
                ui,
                panel,
                12,
                if dark {
                    Color::from_rgb(85, 95, 110)
                } else {
                    edge(ui)
                },
            );
            let mut action = None;
            for item in items {
                if item.clicked(ui) {
                    action = Some(item.action);
                    ui.close();
                }
            }
            action
        })
        .and_then(|r| r.inner)
}

pub(super) fn folder_row(ui: &Ui, target: &Response, row: Rect, open: bool, root: bool) {
    let face = row.shrink2(vec2(1., 2.));
    if open {
        depth::button(ui, face, Style::On, target);
    } else if root || target.hovered() {
        depth::button(ui, face, Style::Outline, target);
    }
}

pub(super) fn folder(ui: &Ui, center: e::Pos2, open: bool) {
    let back = Rect::from_center_size(center + vec2(0., 1.), vec2(16., 11.));
    let lip = xy(back.min, 0., -2., 7.5, 5.);
    let blue = Color::from_rgb(46, 117, 214);
    ui.painter()
        .add(depth::shadow(ui.visuals().dark_mode, 1, 3, 42).as_shape(back, 2));
    ui.painter().rect_filled(lip, 1.6, blue);
    ui.painter().rect_filled(back, 2., blue);
    if open {
        ui.painter()
            .rect_filled(back.shrink(1.3), 1., Color::from_rgb(225, 241, 255));
    }
    let face = back
        .with_min_y(back.top() + if open { 3. } else { 0.5 })
        .expand2(vec2(if open { 0.6 } else { 0. }, 0.));
    depth::gradient(
        ui,
        face,
        2,
        Color::from_rgb(134, 198, 255),
        Color::from_rgb(69, 145, 237),
    );
    depth::rim(ui, face, 2, Color::from_rgb(56, 133, 225));
}

impl App {
    pub(super) fn group_menu(&mut self, target: &Response, group: Option<&str>) -> bool {
        let id = e::Id::new(("group-menu", group));
        if !target.secondary_clicked() && !Popup::is_id_open(&target.ctx, id) {
            return false;
        }
        #[derive(Clone, Copy)]
        enum Action {
            Session,
            Group,
            Rename,
            Remove,
        }
        use Action::*;
        let items = [
            Item::new(Session, "新建会话", ic::PLUS_CIRCLE),
            Item::new(Group, "新建分组", ic::FOLDER_PLUS),
            Item::new(Rename, "重命名分组", ic::PENCIL_SIMPLE).group(),
            Item::new(Remove, "移除分组，保留会话", ic::FOLDER_MINUS).destructive(),
        ];
        let name = group.unwrap_or_default();
        let mut menu = Popup::context_menu(target).id(id);
        if group.is_some() {
            menu = menu.anchor(target).align(e::emath::RectAlign::RIGHT_START);
        }
        let visible = if name.is_empty() {
            &items[..2]
        } else {
            &items[..]
        };
        if let Some(action) = popup(menu, 190., visible) {
            match action {
                Session => self.create(name),
                Group => self.open("新建分组", json!({})),
                Rename => self.open("重命名分组", json!({"name":name,"next":name})),
                Remove => self.open("确认操作", json!({"op":"deleteGroup","name":name})),
            }
        }
        Popup::is_id_open(&target.ctx, id)
    }
}
