#[cfg(not(target_arch = "wasm32"))]
fn main() {}
#[cfg(target_arch = "wasm32")]
fn main() {
    console_error_panic_hook::set_once();
    wasm_bindgen_futures::spawn_local(async {
        use wasm_bindgen::JsCast;
        let window = web_sys::window().unwrap();
        let doc = window.document().unwrap();
        let canvas = doc
            .create_element("canvas")
            .unwrap()
            .dyn_into::<web_sys::HtmlCanvasElement>()
            .unwrap();
        let body = doc.body().unwrap();
        body.style().set_css_text("margin:0;overflow:hidden");
        canvas
            .style()
            .set_css_text("display:block;width:100vw;height:100vh");
        body.append_child(&canvas).unwrap();
        let loc = window.location();
        let endpoint = format!(
            "{}://{}/ws",
            if loc.protocol().unwrap() == "https:" {
                "wss"
            } else {
                "ws"
            },
            loc.host().unwrap()
        );
        let (send, rx) = ewebsock::connect(endpoint, Default::default()).unwrap();
        let (tx, files) = std::sync::mpsc::channel();
        let link = Link {
            send,
            rx,
            tx,
            files,
        };
        eframe::WebRunner::new()
            .start(
                canvas,
                Default::default(),
                Box::new(move |cc| Ok(Box::new(winshaw_ui::App::new(cc, Box::new(link), true)))),
            )
            .await
            .unwrap();
    });
}
#[cfg(target_arch = "wasm32")]
use serde_json::{json, Value as V};
#[cfg(target_arch = "wasm32")]
struct Link {
    send: ewebsock::WsSender,
    rx: ewebsock::WsReceiver,
    tx: std::sync::mpsc::Sender<V>,
    files: std::sync::mpsc::Receiver<V>,
}
#[cfg(target_arch = "wasm32")]
impl winshaw_ui::Transport for Link {
    fn send(&mut self, v: V) {
        self.send.send(ewebsock::WsMessage::Text(v.to_string()))
    }
    fn poll(&mut self) -> Option<V> {
        use ewebsock::{WsEvent, WsMessage};
        if let Ok(v) = self.files.try_recv() {
            return Some(v);
        }
        match self.rx.try_recv()? {
            WsEvent::Message(WsMessage::Text(s)) => serde_json::from_str(&s).ok(),
            WsEvent::Error(_) | WsEvent::Closed => Some(json!({"event":"offline"})),
            _ => None,
        }
    }
    fn pick(&mut self, kind: &str) {
        let tx = self.tx.clone();
        let kind = kind.to_string();
        wasm_bindgen_futures::spawn_local(async move {
            use base64::Engine;
            let mut files = vec![];
            let mut total = 0;
            for file in rfd::AsyncFileDialog::new()
                .pick_files()
                .await
                .unwrap_or_default()
            {
                let bytes = file.read().await;
                total += bytes.len();
                if total > 64 * 1024 * 1024 {
                    let _ = tx.send(json!({"event":"error","message":"单次选择最大 64 MiB"}));
                    return;
                }
                files.push(json!({"name":file.file_name(),"data":base64::engine::general_purpose::STANDARD.encode(bytes)}));
            }
            let _ = tx.send(json!({"event":"picked","kind":kind,"files":files}));
        });
    }
    fn save(&mut self, v: V) {
        use base64::Engine;
        use wasm_bindgen::JsCast;
        let Ok(bytes) =
            base64::engine::general_purpose::STANDARD.decode(v["data"].as_str().unwrap_or(""))
        else {
            return;
        };
        let parts = js_sys::Array::new();
        parts.push(&js_sys::Uint8Array::from(bytes.as_slice()));
        let blob = web_sys::Blob::new_with_u8_array_sequence(&parts).unwrap();
        let url = web_sys::Url::create_object_url_with_blob(&blob).unwrap();
        let doc = web_sys::window().unwrap().document().unwrap();
        let a = doc
            .create_element("a")
            .unwrap()
            .dyn_into::<web_sys::HtmlAnchorElement>()
            .unwrap();
        a.set_download(v["name"].as_str().unwrap_or("download.bin"));
        a.set_href(&url);
        a.click();
        let _ = web_sys::Url::revoke_object_url(&url);
    }
}
