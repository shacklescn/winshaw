//! Shared right-click menus for open tabs and saved sessions.
use super::*;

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
    pub(super) fn new(action: A, label: &'static str, icon: &'static str) -> Self {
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
    pub(super) fn group(mut self) -> Self {
        self.separator = true;
        self
    }
    pub(super) fn shortcut(mut self, shortcut: &'static str) -> Self {
        self.shortcut = shortcut;
        self
    }
    pub(super) fn destructive(mut self) -> Self {
        self.destructive = true;
        self
    }

    fn clicked(&self, ui: &mut Ui) -> bool {
        if self.separator {
            let r = bar(ui, 10.);
            rule(ui, r.center().y, r.left() + 8., r.width() - 16.);
        }
        let sense = if self.enabled {
            e::Sense::click()
        } else {
            e::Sense::hover()
        };
        let (rect, response) = ui.allocate_exact_size(vec2(ui.available_width(), 31.), sense);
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
            (tint(ui), tint(ui))
        } else {
            (ui.visuals().text_color(), muted)
        };
        if highlight {
            let fill = if self.destructive {
                danger.gamma_multiply(0.11)
            } else {
                ui.visuals().selection.bg_fill
            };
            ui.painter().rect_filled(rect, 7., fill);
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
            rect.with_min_x(rect.left() + 36.),
            self.label,
            13.5,
            ink,
            false,
        );
        if !self.shortcut.is_empty() {
            text(
                ui,
                rect.right_center() - vec2(11., 0.),
                e::Align2::RIGHT_CENTER,
                self.shortcut,
                12.5,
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
    let frame = Frame::popup(&target.ctx.style())
        .inner_margin(5)
        .corner_radius(12.);
    e::Popup::context_menu(target)
        .id(id)
        .anchor(anchor)
        .gap(4.)
        .width(202.)
        .frame(frame)
        .close_behavior(e::PopupCloseBehavior::CloseOnClickOutside)
        .show(|ui| {
            ui.set_width(190.);
            ui.spacing_mut().item_spacing = vec2(0., 0.);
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
