//! Shared surfaces for the native and Web renderers. All dimensions are logical points.
use super::*;
use e::{epaint::Shadow, CornerRadius, Rect, StrokeKind};
const fn rgb(r: u8, g: u8, b: u8) -> Color {
    Color::from_rgb(r, g, b)
}

pub(super) fn shadow(dark: bool, y: i8, blur: u8, strength: u8) -> Shadow {
    Shadow {
        offset: [0, y],
        blur,
        spread: 0,
        color: if dark {
            Color::from_black_alpha(strength.saturating_mul(2))
        } else {
            Color::from_rgba_unmultiplied(22, 41, 75, strength)
        },
    }
}

// Only use fixed palette pairs. One two-texel ramp per pair is shared across all
// controls and frames. The UV endpoints hit the centres of the two texels.
pub(super) fn gradient(
    ui: &Ui,
    rect: Rect,
    corners: impl Into<CornerRadius>,
    top: Color,
    bottom: Color,
) {
    if !ui.is_rect_visible(rect) || !rect.is_positive() {
        return;
    }
    let id = e::Id::new(("winshaw-ramp", top, bottom));
    let ramp = ui
        .ctx()
        .data(|data| data.get_temp::<e::TextureHandle>(id))
        .unwrap_or_else(|| {
            let handle = ui.ctx().load_texture(
                "surface",
                e::ColorImage::new([1, 2], vec![top, bottom]),
                e::TextureOptions::LINEAR,
            );
            ui.ctx()
                .data_mut(|data| data.insert_temp(id, handle.clone()));
            handle
        });
    let uv = Rect::from_min_max(e::pos2(0., 0.25), e::pos2(1., 0.75));
    ui.painter()
        .add(e::epaint::RectShape::filled(rect, corners, Color::WHITE).with_texture(ramp.id(), uv));
}

pub(super) fn bar_surface(ui: &Ui, rect: Rect, recessed: bool) {
    let (top, bottom) = match (ui.visuals().dark_mode, recessed) {
        (true, true) => (rgb(24, 29, 37), rgb(36, 43, 54)),
        (true, false) => (rgb(52, 60, 72), rgb(39, 45, 55)),
        (false, true) => (rgb(221, 228, 239), rgb(237, 241, 248)),
        (false, false) => (Color::WHITE, rgb(235, 240, 247)),
    };
    gradient(ui, rect, 0, top, bottom);
}

pub(super) fn card(ui: &Ui, rect: Rect, radius: u8) {
    let dark = ui.visuals().dark_mode;
    let p = ui.painter();
    p.add(shadow(dark, 4, 14, 19).as_shape(rect, radius));
    p.add(shadow(dark, 1, 3, 17).as_shape(rect, radius));
    p.rect(
        rect,
        radius,
        ui.visuals().window_fill,
        Stroke::new(1., edge(ui)),
        StrokeKind::Inside,
    );
}

pub(super) fn rim(ui: &Ui, rect: Rect, radius: u8, border: Color) {
    // Only the top edge catches light, including the rounded shoulders.
    let p = ui.painter();
    let light = Color::from_white_alpha(if ui.visuals().dark_mode { 34 } else { 75 });
    ui.painter_at(rect.with_max_y(rect.center().y)).rect_stroke(
        rect.shrink(1.),
        radius.saturating_sub(1),
        Stroke::new(1., light),
        StrokeKind::Inside,
    );
    p.rect_stroke(rect, radius, Stroke::new(1., border), StrokeKind::Inside);
}

pub(super) fn well(ui: &Ui, rect: Rect, fill: Color, border: Color) {
    let dark = ui.visuals().dark_mode;
    let p = ui.painter();
    p.rect_filled(
        rect.translate(vec2(0., 1.)),
        8.,
        Color::from_white_alpha(if dark { 20 } else { 205 }),
    );
    p.rect(rect, 8., fill, Stroke::new(1., border), StrokeKind::Inside);
    ui.painter_at(rect.with_max_y(rect.top() + 4.)).rect_stroke(
        rect.shrink(1.),
        7.,
        Stroke::new(1., shadow(dark, 0, 0, 18).color),
        StrokeKind::Inside,
    );
}

pub(super) fn button(ui: &Ui, r: Rect, style: Style, response: &e::Response) {
    use Style::*;
    let dark = ui.visuals().dark_mode;
    let pressed = response.is_pointer_button_down_on();
    let (top, bottom, stroke) = match style {
        Primary => (rgb(49, 128, 245), rgb(24, 88, 211), rgb(18, 84, 201)),
        Danger => (rgb(228, 72, 70), rgb(193, 44, 44), rgb(175, 42, 42)),
        On if dark => (rgb(49, 78, 120), rgb(36, 61, 96), rgb(69, 104, 156)),
        On => (rgb(239, 246, 255), rgb(215, 232, 255), rgb(173, 202, 246)),
        _ if dark => (rgb(68, 77, 91), rgb(50, 58, 71), rgb(81, 91, 106)),
        _ => (Color::WHITE, rgb(244, 247, 252), rgb(197, 207, 222)),
    };
    if pressed {
        well(ui, r, bottom.lerp_to_gamma(Color::BLACK, 0.10), stroke);
        return;
    }
    let hover = response.hovered();
    let p = ui.painter();
    let strong = matches!(style, Primary | Danger);
    let shade = if strong {
        bottom.gamma_multiply(0.32)
    } else {
        shadow(dark, 0, 0, 33).color
    };
    p.add(
        Shadow {
            offset: [0, if strong || hover { 2 } else { 1 }],
            blur: if strong || hover { 6 } else { 4 },
            spread: 0,
            color: shade,
        }
        .as_shape(r, 7),
    );
    let mix = if hover { 0.07 } else { 0. };
    gradient(
        ui,
        r,
        7,
        top.lerp_to_gamma(Color::WHITE, mix),
        bottom.lerp_to_gamma(Color::WHITE, mix),
    );
    rim(
        ui,
        r,
        7,
        if hover && !strong {
            stroke.lerp_to_gamma(tint(ui), 0.4)
        } else {
            stroke
        },
    );
}

pub(super) fn tile(ui: &Ui, rect: Rect, accent: Color) {
    let dark = ui.visuals().dark_mode;
    let face = ui.visuals().window_fill;
    let radius = (rect.height() * 0.26).round() as u8;
    ui.painter()
        .add(shadow(dark, 2, 5, 22).as_shape(rect, radius));
    gradient(
        ui,
        rect,
        radius,
        face.lerp_to_gamma(accent, 0.04),
        face.lerp_to_gamma(accent, 0.18),
    );
    rim(ui, rect, radius, face.lerp_to_gamma(accent, 0.28));
}

pub(super) fn indicator(p: &e::Painter, center: e::Pos2, color: Color) {
    p.circle_filled(center, 5.5, color.gamma_multiply(0.16));
    p.circle_filled(center, 3.3, color);
    p.circle_filled(center - vec2(0.6, 1.1), 1.35, Color::from_white_alpha(95));
}
