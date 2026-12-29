use super::*;
use std::time::Instant;

fn redacted(answer: &str, key: &str, partial: bool) -> String {
    if key.is_empty() {
        return answer.to_owned();
    }
    // An API key echoed by a provider can straddle two SSE events.
    let mut safe = answer.replace(key, "***");
    if partial {
        if let Some(n) = key
            .char_indices()
            .rev()
            .map(|(n, _)| n)
            .find(|&n| n <= safe.len() && safe.ends_with(&key[..n]))
        {
            safe.truncate(safe.len() - n);
        }
    }
    safe
}

#[derive(Default)]
struct Stream {
    pending: Vec<u8>,
    text: String,
    length: usize,
    done: bool,
    finished: bool,
}

impl Stream {
    fn push(&mut self, chunk: &[u8]) -> Result<()> {
        // Retain incomplete lines as bytes. Even one UTF-8 scalar can span chunks.
        self.pending.extend_from_slice(chunk);
        let mut consumed = 0;
        for line in self.pending.split_inclusive(|&b| b == b'\n') {
            if !line.ends_with(b"\n") {
                break;
            }
            consumed += line.len();
            let Some(data) = line.strip_prefix(b"data:") else {
                continue;
            };
            let data = std::str::from_utf8(data)?.trim();
            if data == "[DONE]" {
                self.done = true;
                break;
            }
            if data.is_empty() {
                continue;
            }
            let part: V = serde_json::from_str(data).context("流式回答格式无效")?;
            ensure!(part["error"].is_null(), "模型服务中止了回答");
            let item = &part["choices"][0];
            self.finished |= item["finish_reason"].is_string();
            let delta = text(&item["delta"]["content"]);
            self.length += delta.encode_utf16().count();
            ensure!(self.length <= 32000, "AI 回答超过 32,000 字符限制");
            self.text.push_str(delta);
        }
        self.pending.drain(..consumed);
        ensure!(self.pending.len() <= 524288, "流式消息过长");
        Ok(())
    }
}

impl Client {
    pub(super) async fn ai(&self, a: &V) -> Result<V> {
        let (url, key, body) = self.0.db.lock().await.ai_request(a.clone())?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let mut req = http.post(url).json(&body);
        if !key.is_empty() {
            req = req.bearer_auth(&key)
        }
        let mut r = req.send().await.map_err(|e| {
            if e.is_timeout() {
                anyhow!("模型响应超时，请稍后重试")
            } else {
                anyhow!("无法连接模型服务，请检查接口地址和网络")
            }
        })?;
        let status = r.status();
        if !status.is_success() {
            match status.as_u16() {
                401 | 403 => bail!("服务拒绝访问，请检查 API 密钥和模型权限"),
                404 => bail!("接口或模型不存在，请检查地址和模型名称"),
                429 => bail!("服务请求过多或额度不足，请稍后重试"),
                _ => bail!("模型请求失败（HTTP {}），请检查服务配置", status.as_u16()),
            }
        }
        let is_stream = r
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .unwrap_or_default()
                    .trim()
                    .eq_ignore_ascii_case("text/event-stream")
            });
        let answer = if is_stream {
            let mut stream = Stream::default();
            let mut received = 0;
            let mut last = None::<Instant>;
            while let Some(chunk) = r.chunk().await? {
                received += chunk.len();
                ensure!(received <= 8 * 1024 * 1024, "流式响应过大");
                let before = stream.length;
                stream.push(&chunk)?;
                if stream.length > before
                    && last.is_none_or(|at| at.elapsed() >= Duration::from_millis(55))
                {
                    self.send(json!({"event":"aiPartial","seq":a["seq"],"text":redacted(&stream.text,&key,true)})).await;
                    last = Some(Instant::now());
                }
                if stream.done {
                    break;
                }
            }
            if !stream.done {
                stream.push(b"\n")?;
            }
            ensure!(stream.done || stream.finished, "回答意外中断，请重试");
            ensure!(!stream.text.trim().is_empty(), "AI 服务返回了空回答");
            stream.text
        } else {
            let mut data = vec![];
            while let Some(chunk) = r.chunk().await? {
                ensure!(data.len() + chunk.len() <= 524288, "AI 响应过大");
                data.extend_from_slice(&chunk)
            }
            let reply = core("aiReply", serde_json::from_slice(&data)?)?;
            text(&reply).to_owned()
        };
        Ok(json!({"event":"ai","text":redacted(&answer,&key,false)}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_stream_preserves_unicode_and_never_exposes_a_partial_key() {
        let mut s = Stream::default();
        let bytes = ": ping\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"测试\"}}]}\r\n\r\ndata: [DONE]\n\n";
        for b in bytes.as_bytes() {
            s.push(&[*b]).unwrap();
        }
        assert!(s.done);
        assert_eq!(s.text, "测试");
        assert_eq!(redacted("测试 key-", "key-123", true), "测试 ");
        assert_eq!(redacted("测试 key-123", "key-123", false), "测试 ***");
    }
}
