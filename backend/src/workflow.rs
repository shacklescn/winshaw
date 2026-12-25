// Drivers run inside the native Rust process. The web client cannot select a
// driver or call these operations directly.
use super::*;
use std::{future::Future, pin::Pin};
pub type AsyncResult<T> = Result<T>;
type Job = Pin<Box<dyn Future<Output = Result<V>> + Send>>;
type Operation = dyn Fn(&'static str, V) -> Job + Send + Sync;
pub struct Host(Box<Operation>);
pub fn error(s: impl ToString) -> String {
    s.to_string()
}
impl Host {
    pub fn new<F, Fut>(f: F) -> Self
    where
        F: Fn(&'static str, V) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<V>> + Send + 'static,
    {
        Self(Box::new(move |op, arg| {
            let fut = f(op, arg);
            Box::pin(async move { fut.await.map_err(error) })
        }))
    }
    pub async fn call(&self, op: &'static str, arg: &V) -> Result<V> {
        self.0(op, arg.clone()).await
    }
}
