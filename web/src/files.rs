use super::*;
struct Sort {
    column: usize,
    reverse: bool,
}
impl Default for Sort {
    fn default() -> Self {
        Self {
            column: 2,
            reverse: true,
        }
    }
}
#[derive(Default)]
pub(super) struct Pane {
    pub path: String,
    pub seq: u64,
    items: Vec<V>,
    selected: HashSet<String>,
    filter: String,
    history: Vec<String>,
    sort: Sort,
    last_received: String,
    scroll_top: bool,
}
impl Pane {
    fn sort_items(&mut self) {
        let column = self.sort.column;
        let reverse = self.sort.reverse;
        let name = |v: &V| t(&v["name"]).to_lowercase();
        if column == 0 {
            self.items.sort_by_cached_key(name);
            if reverse {
                self.items.reverse()
            }
        } else {
            let k = ["name", "size", "mtime", "mode"][column];
            self.items.sort_by_cached_key(|v| {
                let n = v[k].as_u64();
                let value = n.unwrap_or_default();
                (
                    n.is_none(),
                    if reverse { !value } else { value },
                    column == 2 && t(&v["path"]) != self.last_received,
                    name(v),
                )
            });
        }
    }
    fn sort_by(&mut self, k: usize) {
        self.sort.reverse = if self.sort.column == k {
            !self.sort.reverse
        } else {
            k == 2
        };
        self.sort.column = k;
        self.sort_items();
        self.scroll_top = true;
    }
    fn received(&mut self, target: &V) {
        if self.path != t(&target["dir"]) {
            return;
        }
        self.last_received = t(&target["path"]).to_owned();
        self.sort = Sort::default();
        if !self
            .last_received
            .rsplit('/')
            .next()
            .unwrap_or_default()
            .to_lowercase()
            .contains(&self.filter.to_lowercase())
        {
            self.filter.clear();
        }
        self.scroll_top = true;
    }
    pub fn update(&mut self, v: &V) {
        self.items = list(&v["items"]).to_vec();
        if self.history.last().is_none_or(|s| s != t(&v["path"])) {
            self.last_received.clear();
            self.scroll_top = true;
        }
        self.sort_items();
        self.path = t(&v["path"]).into();
        if self.history.last() != Some(&self.path) {
            self.history.push(self.path.clone())
        }
        self.selected.clear();
    }
    fn selection(&self) -> Vec<V> {
        self.items
            .iter()
            .filter(|x| self.selected.contains(t(&x["path"])))
            .cloned()
            .collect()
    }
}
fn side(i: usize) -> &'static str {
    if i == 0 {
        "local"
    } else {
        "remote"
    }
}
fn size(n: u64) -> String {
    if n < 1024 {
        format!("{n} B")
    } else if n < 1048576 {
        format!("{:.1} K", n as f64 / 1024.)
    } else {
        format!("{:.1} M", n as f64 / 1048576.)
    }
}
struct Payload {
    side: usize,
    seq: u64,
    items: Vec<V>,
}
impl App {
    fn remote_ready(&self) -> bool {
        self.current()
            .is_some_and(|i| !self.tabs[i].session.is_empty() && self.tabs[i].status == "已连接")
    }
    pub(super) fn refresh(&mut self, i: usize) {
        if i == 1 && !self.remote_ready() {
            return;
        }
        self.seq += 1;
        self.panes[i].seq = self.seq;
        self.send(json!({"op":"list","side":side(i),"tab":self.active,"path":self.panes[i].path,"seq":self.seq}));
    }
    pub(super) fn arrival(&mut self, v: &V) {
        let dest = &v["arrival"];
        if dest.is_object() {
            let remote = dest["side"] == "remote";
            if !remote || dest["tab"] == self.active {
                self.panes[usize::from(remote)].received(dest)
            }
        }
    }
    pub(super) fn refresh_all(&mut self) {
        self.refresh(0);
        self.refresh(1)
    }
    pub(super) fn dropped(&mut self, files: V) {
        if self.web {
            for f in list(&files) {
                self.send(json!({"op":"upload","side":"local","tab":self.active,"path":self.panes[0].path,"name":f["name"],"data":f["data"]}))
            }
        } else {
            self.transfer(0, files)
        }
    }
    fn transfer(&mut self, i: usize, items: V) {
        if !self.remote_ready() || self.panes[1].history.is_empty() {
            self.alert = "请先连接 SSH 并打开远端目录".into();
            return;
        }
        self.open(
            "传输确认",
            json!({"tab":self.active,"side":side(i),"dest":self.panes[1-i].path,"items":items}),
        );
    }
    pub(super) fn files(&mut self, ui: &mut Ui) {
        let drops = ui.input(|i| i.raw.dropped_files.clone());
        if !drops.is_empty() && self.dialog.is_empty() {
            let mut files = vec![];
            for f in drops {
                if let Some(p) = f.path {
                    files.push(json!({"path":p}))
                } else if let Some(b) = f.bytes {
                    if b.len() > 64 * 1024 * 1024 {
                        self.alert = "浏览器单次上传限制 64 MiB".into();
                        break;
                    }
                    files.push(json!({"name":f.name,"data":B64.encode(b)}))
                }
            }
            if !files.is_empty() {
                self.dropped(V::Array(files))
            }
        }
        use Style::*;
        let r = bar(ui, 42.);
        depth::bar_surface(ui, r, false);
        let o = r.min;
        let w = r.width();
        text(
            ui,
            r.left_center() + vec2(12., 0.),
            e::Align2::LEFT_CENTER,
            &format!("{}   SFTP 文件工作区", ic::ARROWS_LEFT_RIGHT),
            13.,
            muted(ui),
        );
        let hidden = self.state()["settings"]["showHidden"] == true;
        if control(
            ui,
            xy(o, w - 39., 6., 30., 30.),
            if hidden { ic::EYE } else { ic::EYE_SLASH },
            "显示或隐藏文件",
            if hidden { On } else { Tool },
            16.,
        )
        .clicked()
        {
            self.send(json!({"op":"saveSettings","input":{"showHidden":!hidden}}))
        }
        let mut x = w - 52.;
        if !self.web {
            x -= 92.;
            if control(
                ui,
                xy(o, x, 7., 92., 28.),
                "上传文件夹…",
                "",
                if self.remote_ready() {
                    Outline
                } else {
                    Disabled
                },
                12.,
            )
            .clicked()
            {
                self.io.pick("folder")
            }
            x -= 6.;
        }
        x -= 110.;
        if control(
            ui,
            xy(o, x, 7., 110., 28.),
            &format!(
                "{}  {}",
                ic::FOLDER_OPEN,
                if self.web {
                    "上传到容器…"
                } else {
                    "上传文件…"
                }
            ),
            "",
            if self.web || self.remote_ready() {
                Outline
            } else {
                Disabled
            },
            12.,
        )
        .clicked()
        {
            self.io.pick("upload")
        }
        for (i, icon, label) in [
            (1, ic::ARROW_DOWN, "下载选中"),
            (0, ic::ARROW_UP, "上传选中"),
        ] {
            x -= 94.;
            if control(
                ui,
                xy(o, x, 7., 88., 28.),
                &format!("{icon}  {label}"),
                "",
                if self.remote_ready() && !self.panes[i].selected.is_empty() {
                    Outline
                } else {
                    Disabled
                },
                12.,
            )
            .clicked()
            {
                self.transfer(i, json!(self.panes[i].selection()))
            }
        }
        rule(ui, r.bottom() - 1., o.x, w);
        let rest = ui.available_rect_before_wrap();
        ui.columns(2, |cols| {
            for (i, col) in cols.iter_mut().enumerate() {
                col.push_id(i, |ui| self.pane(ui, i));
            }
        });
        ui.painter()
            .vline(rest.center().x, rest.y_range(), Stroke::new(1., edge(ui)));
    }
    pub(super) fn queue(&mut self, ui: &mut Ui) {
        Frame::new().inner_margin(8).show(ui, |ui| {
            if self.jobs.is_empty() {
                ui.label("在文件工作区上传、下载或拖动文件即可创建传输任务。");
            }
            if !self.jobs.is_empty() {
                let connected = self.remote_ready();
                ui.separator();
                ui.horizontal(|ui| {
                    ui.strong("传输队列");
                    if ui.button("清除已结束").clicked() {
                        self.jobs.retain(|j| j["done"] != true)
                    }
                });
                ScrollArea::vertical()
                    .id_salt("jobs")
                    .max_height(86.)
                    .show(ui, |ui| {
                        for j in &self.jobs {
                            ui.horizontal(|ui| {
                                if j["done"] != true && j["kind"] == "remove" {
                                    if ui.button("停止删除").clicked() {
                                        self.io.send(
                                            json!({"op":"control","id":j["id"],"action":"cancel"}),
                                        );
                                    }
                                } else if j["done"] != true {
                                    for (op, label) in
                                        [("pause", "暂停"), ("run", "继续"), ("cancel", "取消")]
                                    {
                                        if ui.button(label).clicked() {
                                            self.io.send(
                                                json!({"op":"control","id":j["id"],"action":op}),
                                            )
                                        }
                                    }
                                }
                                if j["retry"].is_object()
                                    && ui
                                        .add_enabled(
                                            j["retry"]["tab"] == self.active && connected,
                                            Button::new("重试"),
                                        )
                                        .on_disabled_hover_text("请先重新连接原标签")
                                        .clicked()
                                {
                                    self.io.send(j["retry"].clone())
                                }
                                let msg = t(&j["message"]);
                                let ink = if j["success"] == false {
                                    Color::from_rgb(217, 84, 64)
                                } else {
                                    ui.visuals().text_color()
                                };
                                ui.add(e::Label::new(R::new(msg).color(ink)).truncate())
                                    .on_hover_text(msg);
                                ui.add(e::Label::new(t(&j["source"])).truncate());
                            });
                        }
                    });
            }
        });
    }
    fn pane(&mut self, ui: &mut Ui, i: usize) {
        let remote = i == 1;
        let mut action = "";
        let mut target = V::Null;
        let mut go = None;
        let ready = !remote || self.remote_ready();
        let hidden = self.state()["settings"]["showHidden"] == true;
        let bookmarks = self.state()["bookmarks"].clone();
        use Style::*;
        let desc = if remote {
            if ready {
                self.title()
            } else {
                "未连接服务器".to_string()
            }
        } else if self.web {
            "Web 工作区".into()
        } else {
            "此 Mac".into()
        };
        let pane = &mut self.panes[i];
        let dim = muted(ui);
        let ink = ui.visuals().text_color();
        let r = bar(ui, 97.);
        let o = r.min;
        let w = r.width();
        let badge = xy(o, 12., 16., 29., 29.);
        depth::tile(ui, badge, if remote { tint(ui) } else { dim });
        text(
            ui,
            badge.center(),
            e::Align2::CENTER_CENTER,
            if remote {
                ic::HARD_DRIVES
            } else {
                ic::HARD_DRIVE
            },
            18.,
            if remote { tint(ui) } else { dim },
        );
        text(
            ui,
            o + vec2(50., 21.),
            e::Align2::LEFT_CENTER,
            if remote {
                "远端文件"
            } else if self.web {
                "容器文件"
            } else {
                "本地文件"
            },
            14.,
            ink,
        );
        ui.painter_at(xy(o, 49., 30., w - 160., 20.)).text(
            o + vec2(50., 41.),
            e::Align2::LEFT_CENTER,
            desc,
            e::FontId::proportional(11.6),
            dim,
        );
        if !remote
            && !self.web
            && control(
                ui,
                xy(o, w - 80., 14., 30., 30.),
                ic::FOLDER_OPEN,
                "选择本地目录",
                Tool,
                16.,
            )
            .clicked()
        {
            self.io.pick("dir")
        }
        if control(
            ui,
            xy(o, w - 40., 14., 30., 30.),
            ic::ARROWS_CLOCKWISE,
            "刷新",
            if ready { Tool } else { Muted },
            15.,
        )
        .clicked()
        {
            action = "reload"
        }
        let available = if ready { Tool } else { Muted };
        if control(
            ui,
            xy(o, 5., 59., 26., 29.),
            ic::CARET_LEFT,
            "后退",
            if ready && pane.history.len() > 1 {
                Tool
            } else {
                Muted
            },
            14.,
        )
        .clicked()
        {
            pane.history.pop();
            go = pane.history.last().cloned()
        }
        if control(
            ui,
            xy(o, 31., 59., 26., 29.),
            ic::ARROW_UP,
            "上一级",
            available,
            15.,
        )
        .clicked()
        {
            go = Some(format!("{}/..", pane.path.trim_end_matches('/')))
        }
        let path = xy(o, 58., 59., w - 125., 29.);
        depth::well(ui, path, ui.visuals().extreme_bg_color, edge(ui));
        if ready {
            let r = ui.place(
                path.shrink2(vec2(8., 2.)),
                TextEdit::singleline(&mut pane.path)
                    .font(e::FontId::monospace(12.))
                    .frame(false)
                    .margin(vec2(0., 5.)),
            );
            if r.lost_focus() && ui.input(|i| i.key_pressed(e::Key::Enter)) {
                go = Some(pane.path.clone())
            }
        } else {
            text(
                ui,
                path.left_center() + vec2(8., 0.),
                e::Align2::LEFT_CENTER,
                ".",
                13.,
                dim,
            )
        }
        if control(
            ui,
            xy(o, w - 65., 59., 27., 29.),
            ic::HOUSE,
            "主目录",
            available,
            15.,
        )
        .clicked()
        {
            go = Some(if remote {
                ".".to_string()
            } else {
                t(&self.data["home"]).to_string()
            })
        }
        let popup = control(
            ui,
            xy(o, w - 38., 59., 27., 29.),
            ic::BOOKMARK_SIMPLE,
            "路径书签",
            available,
            15.,
        );
        if ready {
            e::Popup::menu(&popup).width(240.).show(|ui| {
                if ui.button("＋ 添加当前目录").clicked() {
                    action = "bookmark";
                    ui.close()
                }
                for (j, b) in list(&bookmarks)
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| b["side"] == side(i))
                {
                    ui.horizontal(|ui| {
                        if ui.button(t(&b["name"])).clicked() {
                            go = Some(t(&b["path"]).to_owned());
                            ui.close()
                        }
                        if btn(ui, ic::X, "移除") {
                            action = "unmark";
                            target = json!(j);
                            ui.close()
                        }
                    });
                }
            });
        }
        let tools = bar(ui, 34.);
        depth::bar_surface(ui, tools, false);
        rule(ui, tools.top(), o.x, w);
        rule(ui, tools.bottom(), o.x, w);
        for (k, (icon, label, op)) in [
            (ic::FOLDER_PLUS, "新建文件夹", "mkdir"),
            (ic::PENCIL_SIMPLE, "重命名", "rename"),
            (ic::TRASH, "删除", "remove"),
            (ic::SHIELD_CHECK, "修改权限", "chmod"),
            (ic::DOWNLOAD_SIMPLE, "保存到浏览器", "download"),
        ]
        .iter()
        .enumerate()
        {
            if !self.web && k == 4 {
                continue;
            }
            let active = ready && (k == 0 || pane.selected.len() == 1);
            if control(
                ui,
                xy(tools.min, 6. + k as f32 * 27., 4., 25., 26.),
                icon,
                label,
                if active { Tool } else { Muted },
                15.,
            )
            .clicked()
            {
                action = op
            }
        }
        let search = xy(tools.min, w - 158., 4., 150., 26.);
        if ready {
            depth::well(
                ui,
                search,
                ui.visuals().extreme_bg_color,
                if pane.filter.is_empty() {
                    edge(ui)
                } else {
                    tint(ui)
                },
            );
        }
        text(
            ui,
            search.left_center() + vec2(11., 0.),
            e::Align2::CENTER_CENTER,
            ic::MAGNIFYING_GLASS,
            14.,
            dim,
        );
        if ready {
            ui.place(
                xy(search.min, 20., 0., 105., 25.),
                TextEdit::singleline(&mut pane.filter)
                    .frame(false)
                    .margin(vec2(0., 5.))
                    .font(e::FontId::proportional(12.))
                    .hint_text(R::new("过滤文件…").color(dim)),
            );
            if !pane.filter.is_empty()
                && control(
                    ui,
                    xy(search.min, 125., 1., 24., 24.),
                    ic::X,
                    "清除筛选",
                    Tool,
                    13.,
                )
                .clicked()
            {
                pane.filter.clear()
            }
        } else {
            text(
                ui,
                search.left_center() + vec2(20., 0.),
                e::Align2::LEFT_CENTER,
                "过滤文件…",
                12.,
                dim,
            )
        }
        let header = bar(ui, 31.);
        let mode = w >= 495.;
        let wide = w >= 455.;
        let extra = if wide { 36. } else { 0. };
        let reserve = (if mode { 220. } else { 169. }) + extra;
        for (k, title, x, width) in [
            (0, "名称", 9., 65.),
            (1, "大小", w - 164. - extra, 58.),
            (2, "修改日期", w - 93. - extra, 88. + extra),
            (3, "权限", w - 218. - extra, 50.),
        ] {
            if k == 3 && !mode {
                continue;
            }
            let rect = xy(header.min, x, 2., width, 26.);
            let resp = ui.interact(rect, ui.id().with(("sort", k)), e::Sense::click());
            let arrow = if pane.sort.column == k {
                if pane.sort.reverse {
                    " ↓"
                } else {
                    " ↑"
                }
            } else {
                ""
            };
            text(
                ui,
                if k == 0 {
                    rect.left_center()
                } else {
                    rect.center()
                },
                if k == 0 {
                    e::Align2::LEFT_CENTER
                } else {
                    e::Align2::CENTER_CENTER
                },
                &format!("{title}{arrow}"),
                11.8,
                dim,
            );
            if resp.clicked() {
                pane.sort_by(k);
            }
        }
        rule(ui, header.bottom(), o.x, w);
        if !ready {
            let pt = header.center_bottom() + vec2(0., 73.);
            text(ui, pt, e::Align2::CENTER_CENTER, ic::HARD_DRIVES, 28., dim);
            text(
                ui,
                pt + vec2(0., 33.),
                e::Align2::CENTER_CENTER,
                "未连接服务器",
                14.,
                dim,
            );
            text(
                ui,
                pt + vec2(0., 60.),
                e::Align2::CENTER_CENTER,
                "双击左侧 SSH 会话连接远端文件。",
                12.,
                dim,
            );
            return;
        }
        let q = pane.filter.to_lowercase();
        let rows: Vec<_> = pane
            .items
            .iter()
            .filter(|m| {
                let name = t(&m["name"]);
                (hidden || !name.starts_with('.')) && name.to_lowercase().contains(&q)
            })
            .collect();
        let rect = ui.available_rect_before_wrap();
        let area = ui.interact(rect, ui.id().with("drop"), e::Sense::hover());
        if rows.is_empty() {
            let pt = rect.center_top() + vec2(0., 73.);
            text(ui, pt, e::Align2::CENTER_CENTER, ic::FOLDER_OPEN, 28., dim);
            text(
                ui,
                pt + vec2(0., 33.),
                e::Align2::CENTER_CENTER,
                if q.is_empty() {
                    "目录为空"
                } else {
                    "没有匹配的文件"
                },
                14.,
                dim,
            );
            text(
                ui,
                pt + vec2(0., 60.),
                e::Align2::CENTER_CENTER,
                "试试其他名称，或显示隐藏文件。",
                12.,
                dim,
            );
        }
        let mut scroll = ScrollArea::vertical().auto_shrink([false, false]);
        if std::mem::take(&mut pane.scroll_top) {
            scroll = scroll.vertical_scroll_offset(0.);
        }
        scroll.show_rows(ui, 34., rows.len(), |ui, range| {
            for n in range {
                let m = rows[n];
                let path = t(&m["path"]);
                let dir = m["type"] == "directory";
                let (rect, r) = ui.allocate_exact_size(
                    vec2(ui.available_width(), 34.),
                    e::Sense::click_and_drag(),
                );
                let p = ui.painter_at(rect);
                if pane.selected.contains(path) {
                    p.rect_filled(rect, 5., ui.visuals().selection.bg_fill);
                    p.rect_filled(xy(rect.min, 2., 6., 3., 22.), 1.5, tint(ui));
                } else if r.hovered() || n % 2 == 1 {
                    p.rect_filled(
                        rect,
                        4.,
                        if r.hovered() {
                            soft(ui)
                        } else {
                            chrome(ui.visuals().dark_mode).gamma_multiply(0.63)
                        },
                    );
                }
                let pt = rect.left_center();
                p.text(
                    pt + vec2(12., 0.),
                    e::Align2::LEFT_CENTER,
                    if dir { ic::FOLDER } else { ic::FILE },
                    e::FontId::proportional(17.),
                    if dir { tint(ui) } else { dim },
                );
                let name_rect = rect.shrink2(vec2(0., 0.)).intersect(e::Rect::from_min_max(
                    rect.min,
                    rect.right_bottom() - vec2(reserve, 0.),
                ));
                ui.painter_at(name_rect).text(
                    pt + vec2(36., 0.),
                    e::Align2::LEFT_CENTER,
                    t(&m["name"]),
                    e::FontId::proportional(13.),
                    ui.visuals().text_color(),
                );
                let date = m["mtime"]
                    .as_i64()
                    .and_then(chrono::DateTime::from_timestamp_millis)
                    .map(|d| {
                        d.with_timezone(&chrono::Local)
                            .format(if wide {
                                "%Y-%m-%d %H:%M"
                            } else {
                                "%m-%d %H:%M"
                            })
                            .to_string()
                    })
                    .unwrap_or_else(|| "—".to_string());
                let file_size = if dir {
                    "—".to_string()
                } else {
                    size(m["size"].as_u64().unwrap_or_default())
                };
                text(
                    ui,
                    pt + vec2(w - 135. - extra, 0.),
                    e::Align2::CENTER_CENTER,
                    &file_size,
                    12.,
                    dim,
                );
                text(
                    ui,
                    pt + vec2(w - 49. - extra / 2., 0.),
                    e::Align2::CENTER_CENTER,
                    &date,
                    11.8,
                    dim,
                );
                if mode {
                    text(
                        ui,
                        pt + vec2(w - 193. - extra, 0.),
                        e::Align2::CENTER_CENTER,
                        &format!("{:03o}", m["mode"].as_u64().unwrap_or_default()),
                        12.,
                        dim,
                    )
                }
                if r.double_clicked() {
                    if dir || m["type"] == "symlink" {
                        go = Some(path.to_owned())
                    } else {
                        action = "read";
                        target = m.clone()
                    }
                } else if r.clicked() {
                    let multi =
                        ui.input(|i| i.modifiers.command || i.modifiers.ctrl || i.modifiers.shift);
                    if !multi {
                        pane.selected.clear()
                    }
                    if !pane.selected.remove(path) {
                        pane.selected.insert(path.into());
                    }
                }
                if r.drag_started() {
                    if !pane.selected.contains(path) {
                        pane.selected.clear();
                        pane.selected.insert(path.into());
                    }
                    r.dnd_set_drag_payload(Payload {
                        side: i,
                        seq: pane.seq,
                        items: rows
                            .iter()
                            .copied()
                            .filter(|v| pane.selected.contains(t(&v["path"])))
                            .cloned()
                            .collect(),
                    });
                }
                r.on_hover_text(path).context_menu(|ui| {
                    for (op, label) in [
                        ("copy", if remote { "下载" } else { "上传" }),
                        ("read", "编辑文本"),
                        ("rename", "重命名"),
                        ("chmod", "修改权限"),
                        ("remove", "删除"),
                    ] {
                        if ui.button(label).clicked() {
                            action = op;
                            target = m.clone();
                            ui.close()
                        }
                    }
                });
            }
        });
        if area
            .dnd_hover_payload::<Payload>()
            .is_some_and(|p| p.side != i)
        {
            ui.painter()
                .rect_stroke(rect, 6., Stroke::new(2., BLUE), e::StrokeKind::Inside);
        }
        if let Some(d) = area.dnd_release_payload::<Payload>() {
            if d.side != i && self.panes[d.side].seq == d.seq {
                self.transfer(d.side, json!(d.items))
            }
            return;
        }
        if let Some(path) = go {
            pane.path = path;
            pane.filter.clear();
            self.refresh(i);
            return;
        }
        if action.is_empty() {
            return;
        }
        if action == "reload" {
            self.refresh(i);
            return;
        }
        if action == "bookmark" || action == "unmark" {
            let mut b = bookmarks;
            if action == "bookmark" {
                b.as_array_mut()
                    .unwrap()
                    .push(json!({"name":pane.path,"path":pane.path,"side":side(i)}))
            } else {
                b.as_array_mut()
                    .unwrap()
                    .remove(target.as_u64().unwrap() as usize);
            }
            self.send(json!({"op":"saveBookmarks","input":b}));
            return;
        }
        if action == "mkdir" {
            target = json!({"path":pane.path})
        }
        if target.is_null() {
            let selected = pane.selection();
            if selected.len() != 1 {
                self.alert = "请选择一项".into();
                return;
            }
            target = selected[0].clone();
        }
        let msg = json!({"op":action,"side":side(i),"tab":self.active,"path":target["path"],"name":target["name"],"octal":format!("{:03o}",target["mode"].as_u64().unwrap_or_default())});
        match action {
            "read" | "download" => self.send(msg),
            "copy" => self.transfer(i, json!([target])),
            _ => self.open(
                match action {
                    "mkdir" => "新建文件夹",
                    "rename" => "重命名",
                    "chmod" => "修改权限",
                    _ => "确认操作",
                },
                msg,
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_panes_mix_types_by_newest_modification() {
        for side in ["remote", "local"] {
            let mut pane = Pane::default();
            pane.update(&json!({"path":"/demo","side":side,"items":[
                {"name":"a","type":"directory","mtime":1000},
                {"name":"b","type":"directory","mtime":2000},
                {"name":"c","type":"file","mtime":3000},
                {"name":"d","type":"file","mtime":1500},
                {"name":"e","type":"directory","mtime":null}
            ]}));
            let names: Vec<_> = pane.items.iter().map(|m| t(&m["name"])).collect();
            assert_eq!(names, ["c", "b", "d", "a", "e"]);
        }
    }

    #[test]
    fn completed_transfer_reveals_matching_destination_and_wins_timestamp_ties() {
        let mut pane = Pane::default();
        let listing = json!({"path":"/demo","items":[
            {"name":"b","path":"/demo/b","mtime":1000,"type":"directory"},
            {"name":"a","path":"/demo/a","mtime":1000,"type":"file"},
            {"name":"z","path":"/demo/z","mtime":1000,"type":"file"}
        ]});
        pane.update(&listing);
        pane.sort_by(0);
        pane.filter = "a".into();
        pane.scroll_top = false;
        pane.received(&json!({"dir":"/other","path":"/other/z"}));
        assert!(!pane.scroll_top);
        assert_eq!(pane.filter, "a");
        assert_eq!(pane.sort.column, 0);
        pane.received(&json!({"dir":"/demo","path":"/demo/z"}));
        pane.update(&listing);
        assert!(pane.scroll_top);
        assert_eq!(pane.filter, "");
        assert_eq!(pane.items[0]["name"], "z");
        assert_eq!(pane.sort.column, 2);
        assert!(pane.sort.reverse);
        pane.sort_by(0);
        assert_eq!(pane.items[0]["name"], "a");
        pane.sort_by(2);
        assert_eq!(pane.items[0]["name"], "z");
    }
}
