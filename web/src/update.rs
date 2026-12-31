//! The native Mac connection owns the update files. UI state never contains
//! an executable path, a private key, or a user-supplied download link.
use super::*;
const TITLE: &str = "软件更新";
const INTERVAL: f64 = 6. * 3600.;

#[derive(Default)]
pub(super) struct Updates {
    pub(super) phase: String,
    version: String,
    notes: String,
    error: String,
    size: u64,
    percent: u64,
    announced: String,
    next_check: f64,
    auto_install: bool,
}

impl App {
    fn check_release(&mut self) {
        self.updates.phase = "checking".into();
        self.updates.error.clear();
        self.send(json!({"op":"macUpdate","action":"check"}));
    }
    pub(super) fn show_update(&mut self) {
        if self.web {
            return;
        }
        self.open(TITLE, V::Null);
        if !matches!(
            self.updates.phase.as_str(),
            "available" | "checking" | "downloading" | "prepared" | "installing"
        ) {
            self.check_release();
        } else {
            self.updates.announced = self.updates.version.clone();
        }
    }
    pub(super) fn update_event(&mut self, v: &V, ctx: &Context) {
        if self.web {
            return;
        }
        let phase = t(&v["state"]);
        match phase {
            "available" => {
                self.updates.version = t(&v["version"]).into();
                self.updates.size = v["size"].as_u64().unwrap_or_default();
                self.updates.notes = t(&v["notes"]).into();
                if self.dialog == TITLE {
                    self.updates.announced = self.updates.version.clone();
                }
            }
            "downloading" => self.updates.percent = v["percent"].as_u64().unwrap_or_default(),
            "prepared" => {
                self.updates.auto_install =
                    self.updates.phase == "downloading" && self.dialog == TITLE
            }
            "restarted" => ctx.send_viewport_cmd(e::ViewportCommand::Close),
            "failed" => self.updates.error = t(&v["message"]).into(),
            "current" => self.updates.version.clear(),
            _ => return,
        }
        self.updates.phase = phase.into();
        self.updates.next_check = ctx.input(|i| i.time) + INTERVAL;
    }
    fn transferring(&self) -> bool {
        self.jobs.iter().any(|j| j["done"] != true) || self.tabs.iter().any(|tab| tab.modem)
    }
    pub(super) fn install_update(&mut self) {
        if self.dialog == TITLE
            && self.updates.phase == "prepared"
            && !self.transferring()
            && self.prompts.is_empty()
            && self.alert.is_empty()
        {
            self.updates.phase = "installing".into();
            self.send(json!({"op":"macUpdate","action":"install"}));
        }
    }
    pub(super) fn update_tick(&mut self, ctx: &Context) {
        if self.web {
            return;
        }
        if self.updates.phase == "installing" && ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(e::ViewportCommand::CancelClose);
        }
        if std::mem::take(&mut self.updates.auto_install) {
            self.install_update();
        }
        if !self.dialog.is_empty() || !self.alert.is_empty() || !self.prompts.is_empty() {
            return;
        }
        let now = ctx.input(|i| i.time);
        if self.updates.phase == "available"
            && self.updates.announced != self.updates.version
            && self.tabs.is_empty()
            && !self.transferring()
            && !e::Popup::is_any_open(ctx)
            && !ctx.wants_keyboard_input()
        {
            self.show_update();
        } else if now >= self.updates.next_check
            && matches!(
                self.updates.phase.as_str(),
                "" | "available" | "failed" | "current"
            )
        {
            self.updates.next_check = now + INTERVAL;
            self.check_release();
        }
    }
    pub(super) fn cancel_update(&mut self) {
        if matches!(
            self.updates.phase.as_str(),
            "downloading" | "prepared" | "checking"
        ) {
            self.send(json!({"op":"macUpdate","action":"cancel"}));
            self.updates.auto_install = false;
            self.updates.phase = if self.updates.phase == "checking" {
                ""
            } else {
                "available"
            }
            .into();
        }
    }
    pub(super) fn update_badge(&mut self, ui: &mut Ui, bar: e::Rect) {
        if !self.web
            && self.updates.phase == "available"
            && control(
                ui,
                e::Rect::from_center_size(bar.right_center() - vec2(288., 0.), vec2(98., 24.)),
                &format!("{}  发现新版", ic::ARROW_CIRCLE_UP),
                "查看可用更新",
                Style::Link,
                12.,
            )
            .clicked()
        {
            self.show_update();
        }
    }
    pub(super) fn update_content(&mut self, ui: &mut Ui) {
        let current = env!("CARGO_PKG_VERSION");
        let phase = self.updates.phase.as_str();
        let downloading = phase == "downloading";
        let working = matches!(phase, "checking" | "downloading" | "installing");
        let (heading, icon) = match phase {
            "checking" => ("正在检查更新", ic::ARROWS_CLOCKWISE),
            "current" => ("已是最新正式版", ic::CHECK_CIRCLE),
            "available" => ("发现新版本", ic::ARROW_CIRCLE_UP),
            "downloading" if self.updates.percent == 100 => ("正在验证安装包", ic::SHIELD_CHECK),
            "downloading" => ("正在下载更新", ic::DOWNLOAD_SIMPLE),
            "prepared" => ("更新已准备好", ic::CHECK_CIRCLE),
            "installing" | "restarted" => ("正在安装并重新启动", ic::ARROWS_CLOCKWISE),
            _ => ("暂时无法更新", ic::WARNING_CIRCLE),
        };
        let top = bar(ui, 56.);
        let tile = xy(top.min, 0., 3., 48., 48.);
        let accent = if phase == "failed" {
            Color::from_rgb(224, 106, 47)
        } else {
            tint(ui)
        };
        depth::tile(ui, tile, accent);
        text(
            ui,
            tile.center(),
            e::Align2::CENTER_CENTER,
            icon,
            27.,
            accent,
        );
        title_text(
            ui,
            xy(top.min, 62., 0., 390., 28.),
            heading,
            17.,
            ui.visuals().text_color(),
        );
        let subtitle = if matches!(
            phase,
            "available" | "prepared" | "downloading" | "installing"
        ) {
            format!(
                "winshaw  {current}   →   {}     ·     {:.1} MB",
                self.updates.version,
                self.updates.size as f64 / 1_000_000.
            )
        } else {
            format!("winshaw  {current}    ·    macOS")
        };
        text(
            ui,
            top.min + vec2(62., 40.),
            e::Align2::LEFT_CENTER,
            &subtitle,
            13.,
            muted(ui),
        );

        if phase == "available" && !self.updates.notes.is_empty() {
            Frame::new()
                .fill(soft(ui))
                .corner_radius(9.)
                .inner_margin(12)
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.label(R::new(&self.updates.notes).size(13.5));
                });
        }
        if downloading {
            ui.add(e::ProgressBar::new(self.updates.percent as f32 / 100.).desired_height(8.));
            ui.colored_label(
                muted(ui),
                format!(
                    "已下载 {}%   ·   完成后自动验签并重启",
                    self.updates.percent
                ),
            );
        } else if working {
            ui.horizontal(|ui| {
                ui.spinner();
                ui.colored_label(
                    muted(ui),
                    if phase == "checking" {
                        "正在查询 GitHub 正式版…"
                    } else {
                        "请等待新窗口打开，期间请勿退出应用。"
                    },
                );
            });
        } else if phase == "failed" {
            ui.label(&self.updates.error);
            ui.hyperlink_to(
                "查看 GitHub 正式版",
                "https://github.com/shacklescn/winshaw/releases/latest",
            );
        } else if phase == "current" {
            ui.colored_label(muted(ui), "启动时自动检查，运行期间每 6 小时检查一次。");
        } else if self.transferring() {
            ui.colored_label(
                Color::from_rgb(224, 130, 44),
                "仍有文件任务，请等待任务完成后再更新。",
            );
        } else {
            let count = self
                .tabs
                .iter()
                .filter(|tab| tab.status != "已断开")
                .count();
            let warning = if count == 0 {
                "应用将自动重启，保留已保存的会话、密钥和偏好设置。".into()
            } else {
                format!("重启会关闭 {count} 个活动终端。请先保存工作，已保存的会话和密钥会保留。")
            };
            ui.colored_label(muted(ui), warning);
        }
        ui.add_space(4.);
        ui.separator();
        let buttons = bar(ui, 36.);
        if matches!(phase, "installing" | "restarted") {
            return;
        }
        let primary = match phase {
            "available" => "更新并重启",
            "prepared" => "安装并重启",
            "failed" => "重新检查",
            "current" => "完成",
            _ => "",
        };
        let dismiss = match phase {
            "downloading" => "取消下载",
            "checking" => "取消",
            "failed" => "关闭",
            _ => "稍后提醒",
        };
        if phase != "current"
            && control(
                ui,
                xy(buttons.min, 0., 1., 90., 34.),
                dismiss,
                "",
                Style::Outline,
                13.5,
            )
            .clicked()
        {
            self.dismiss();
            return;
        }
        let disabled = matches!(phase, "available" | "prepared") && self.transferring();
        if !primary.is_empty()
            && control(
                ui,
                xy(buttons.min, buttons.width() - 128., 1., 128., 34.),
                primary,
                "",
                if disabled {
                    Style::Disabled
                } else {
                    Style::Primary
                },
                13.5,
            )
            .clicked()
        {
            match phase {
                "available" => {
                    self.updates.phase = "downloading".into();
                    self.updates.percent = 0;
                    self.send(json!({"op":"macUpdate","action":"download"}));
                }
                "prepared" => self.install_update(),
                "failed" => self.check_release(),
                _ => self.dismiss(),
            }
        }
    }
}
