use super::*;

type Command = Item<&'static str>;
const fn cmd(label: &'static str, icon: &'static str) -> Command {
    Item::new(label, label, icon)
}

const MENUS: [(&str, &[Command]); 7] = [
    (
        "文件",
        &[
            cmd("新建会话", ic::PLUS_CIRCLE).shortcut("⌘N"),
            cmd("新建本地终端", ic::TERMINAL_WINDOW).shortcut("⌘T"),
            cmd("导入会话", ic::ARROW_LINE_DOWN).group(),
            cmd("导出会话", ic::ARROW_LINE_UP),
            cmd("关闭当前标签", ic::X).group().shortcut("⌘W"),
        ],
    ),
    (
        "编辑",
        &[
            cmd("编辑当前会话", ic::NOTE_PENCIL),
            cmd("搜索会话", ic::LIST_MAGNIFYING_GLASS)
                .group()
                .shortcut("⌘K"),
            cmd("搜索终端", ic::MAGNIFYING_GLASS).shortcut("⌘F"),
        ],
    ),
    (
        "查看",
        &[
            cmd("终端", ic::TERMINAL).shortcut("⌘1"),
            cmd("文件管理", ic::FOLDER_OPEN).shortcut("⌘2"),
            cmd("会话管理器", ic::SIDEBAR_SIMPLE),
            cmd("切换主题", ic::MOON_STARS).group(),
            cmd("增大终端字号", ic::MAGNIFYING_GLASS_PLUS).shortcut("⌘+"),
            cmd("减小终端字号", ic::MAGNIFYING_GLASS_MINUS).shortcut("⌘−"),
            cmd("最大化 / 还原", ic::CORNERS_OUT).group(),
        ],
    ),
    (
        "工具",
        &[
            cmd("终端设置…", ic::GEAR_SIX).shortcut("⌘,"),
            cmd("SSH Key 管理", ic::KEY),
            cmd("AI 助手", ic::SPARKLE).shortcut("⌘I"),
            cmd("双终端分屏", ic::COLUMNS).group(),
            cmd("广播输入", ic::BROADCAST),
            cmd("命令片段", ic::FILE_CODE),
            cmd("主机指纹", ic::FINGERPRINT).group(),
            cmd("导出日志", ic::FILE_ARROW_DOWN),
        ],
    ),
    (
        "标签",
        &[
            cmd("新建本地终端", ic::TERMINAL_WINDOW).shortcut("⌘T"),
            cmd("添加连接", ic::PLUS_CIRCLE),
            cmd("复制会话", ic::COPY_SIMPLE),
            cmd("平铺所有标签", ic::GRID_FOUR).group(),
            cmd("左右排列", ic::COLUMNS),
            cmd("上下排列", ic::ROWS),
            cmd("合并所有标签组", ic::STACK),
            cmd("断开", ic::PLUGS).group(),
            cmd("重新连接", ic::ARROWS_CLOCKWISE),
            cmd("关闭当前标签", ic::X).group().shortcut("⌘W"),
        ],
    ),
    (
        "窗口",
        &[
            cmd("会话管理器", ic::SIDEBAR_SIMPLE),
            cmd("结束分屏", ic::CORNERS_IN),
            cmd("组合输入", ic::KEYBOARD).group(),
            cmd("传输队列", ic::LIST_CHECKS),
        ],
    ),
    (
        "帮助",
        &[
            cmd("关于 winshaw 与快捷键", ic::INFO),
            #[cfg(target_os = "macos")]
            cmd("检查更新…", ic::ARROWS_CLOCKWISE),
        ],
    ),
];

impl App {
    fn menu_enabled(&self, cmd: &str, online: bool) -> bool {
        match cmd {
            "断开" => online,
            "重新连接" => !online && !self.tabs.is_empty(),
            "编辑当前会话" => self
                .current()
                .is_some_and(|i| !self.tabs[i].session.is_empty()),
            "双终端分屏" | "广播输入" | "平铺所有标签" | "左右排列" | "上下排列" => {
                self.tabs.len() >= 2
            }
            "结束分屏" | "合并所有标签组" => self.split.is_some(),
            "搜索终端" | "关闭当前标签" | "复制会话" | "导出日志" => {
                !self.tabs.is_empty()
            }
            _ => true,
        }
    }

    pub(crate) fn application_menus(&mut self, ui: &mut Ui, o: e::Pos2, width: f32, online: bool) {
        let bar = xy(o, 10., 6., width * MENUS.len() as f32 + 2., 32.);
        let dark = ui.visuals().dark_mode;
        let (top, bottom) = if dark {
            (Color::from_rgb(65, 74, 89), Color::from_rgb(46, 53, 65))
        } else {
            (Color::WHITE, Color::from_rgb(240, 244, 251))
        };
        ui.painter()
            .add(depth::shadow(dark, 2, 4, 25).as_shape(bar, 8));
        depth::gradient(ui, bar, 8, top, bottom);
        depth::rim(ui, bar, 8, edge(ui));

        let id = |n| e::Id::new(("application-menu", n));
        let mut active = (0..MENUS.len()).find(|&n| Popup::is_id_open(ui.ctx(), id(n)));
        // Determine the active heading before painting so a switch draws only one popup.
        let targets: [Response; MENUS.len()] = std::array::from_fn(|n| {
            let rect = xy(o, 11. + n as f32 * width, 7., width, 30.);
            let hit = ui.interact(rect, ui.id().with(("heading", n)), e::Sense::click());
            hit.widget_info(|| e::WidgetInfo::labeled(e::WidgetType::Button, true, MENUS[n].0));
            if hit.clicked() {
                Popup::toggle_id(ui.ctx(), id(n));
                active = if active == Some(n) { None } else { Some(n) };
            } else if active.is_some()
                && active != Some(n)
                && hit.hovered()
                && ui.input(|i| !i.pointer.any_down())
            {
                Popup::open_id(ui.ctx(), id(n));
                active = Some(n);
            }
            hit
        });
        for (n, hit) in targets.iter().enumerate() {
            let selected = active == Some(n);
            let rect = hit.rect;
            if n > 0 && !selected && active != Some(n - 1) {
                ui.painter().vline(
                    rect.left(),
                    rect.top() + 7. ..=rect.bottom() - 7.,
                    Stroke::new(1., edge(ui).gamma_multiply(0.75)),
                );
            }
            if selected || hit.is_pointer_button_down_on() {
                depth::well(
                    ui,
                    rect.shrink(1.),
                    ui.visuals().selection.bg_fill,
                    tint(ui).gamma_multiply(0.45),
                );
            } else if hit.hovered() || hit.has_focus() {
                ui.painter().rect_filled(rect.shrink(2.), 6., soft(ui));
            }
            text(
                ui,
                rect.center(),
                Align2::CENTER_CENTER,
                MENUS[n].0,
                13.,
                if selected {
                    active_ink(ui)
                } else {
                    ui.visuals().text_color()
                },
            );
        }
        if let Some(n) = active {
            let entries: Vec<_> = MENUS[n]
                .1
                .iter()
                .filter(|entry| !self.web || entry.action != "检查更新…")
                .map(|entry| {
                    if entry.action == "双终端分屏" && self.split.is_some() {
                        cmd("结束分屏", ic::CORNERS_IN).group()
                    } else {
                        entry.enabled(self.menu_enabled(entry.action, online))
                    }
                })
                .collect();
            let menu = Popup::menu(&targets[n]).id(id(n)).open_memory(None);
            if let Some(action) = popup(menu, 212., &entries) {
                self.action(action);
            }
        }
    }
}
