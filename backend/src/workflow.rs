// Host capabilities are supplied per invocation. Only the host holds file descriptors,
// SSH clients, private keys and abort signals. Preserve original platform exceptions.
use super::*;
use js_sys::{Error, Function, Promise};
use wasm_bindgen_futures::JsFuture;
pub type AsyncResult<T> = std::result::Result<T, JsValue>;
pub fn error(msg: impl AsRef<str>) -> JsValue {
    Error::new(msg.as_ref()).into()
}
pub struct Host(Function);
impl Host {
    pub async fn call(&self, op: &str, args: &V) -> AsyncResult<V> {
        let p = self
            .0
            .call2(&JsValue::UNDEFINED, &op.into(), &args.to_string().into())?;
        let value = JsFuture::from(Promise::resolve(&p)).await?;
        serde_json::from_str(
            &value
                .as_string()
                .ok_or_else(|| error("Missing host response"))?,
        )
        .map_err(|_| error("Invalid host response"))
    }
}
#[wasm_bindgen]
pub async fn workflow(method: String, input: String, callback: Function) -> AsyncResult<String> {
    let host = Host(callback);
    let args: V = serde_json::from_str(&input).map_err(|_| error("请求格式无效"))?;
    let result = match method.as_str() {
        "openSession" => session::open(&host, &args).await?,
        "connect" | "duplicate" => terminal::connect(&host, &args, method == "duplicate").await?,
        "readText" | "writeText" | "mutate" => files::run(&host, &method, &args).await?,
        "enqueue" => transfer::enqueue(&host, &args).await?,
        "transfer" => transfer::run(&host, &args).await?,
        _ => return Err(error("Unsupported workflow")),
    };
    Ok(result.to_string())
}
