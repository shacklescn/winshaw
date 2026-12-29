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
            let data = std::str::from_utf8(data)
                .map_err(|_| anyhow!("流式回答编码异常，请尝试关闭流式回答"))?
                .trim();
            if data == "[DONE]" {
                self.done = true;
                break;
            }
            if data.is_empty() {
                continue;
            }
            let part: V = serde_json::from_str(data)
                .map_err(|_| anyhow!("流式回答格式异常，请尝试关闭流式回答"))?;
            check_service_error(&part)?;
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

fn transport_error(e: reqwest::Error) -> anyhow::Error {
    if e.is_timeout() {
        anyhow!("模型响应超时，请稍后重试")
    } else if e.is_connect() {
        anyhow!("无法连接模型服务，请检查地址、网络和证书")
    } else if e.is_builder() {
        anyhow!("无法创建请求，请检查接口地址和 API 密钥")
    } else {
        anyhow!("连接中断，请检查网络后重试")
    }
}

fn status_message(code: u16) -> &'static str {
    match code {
        300..=399 => "接口发生跳转，请填写最终 API 地址",
        400 | 422 => "请求参数无效，请检查模型名称和接口格式",
        401 | 403 => "认证失败，请检查 API 密钥和模型权限",
        404 | 405 => "接口或模型不存在，请检查 /v1 和模型名称",
        408 | 504 => "模型服务超时，请稍后重试",
        429 => "请求过于频繁或额度不足，请稍后重试",
        500..=599 => "模型服务暂时不可用，请稍后重试",
        _ => "请求失败，请检查模型服务配置",
    }
}

// Do not display raw upstream error bodies. They can contain secrets or HTML.
fn check_service_error(value: &V) -> Result<()> {
    let e = &value["error"];
    if !e.is_null() {
        let msg = match text(&e["code"]) {
            "invalid_api_key" | "authentication_error" => status_message(401),
            "model_not_found" => status_message(404),
            "insufficient_quota" | "rate_limit_exceeded" => status_message(429),
            _ => "模型服务拒绝了请求，请检查模型、密钥和额度",
        };
        bail!("{msg}");
    }
    Ok(())
}

fn parse_answer(data: &[u8]) -> Result<String> {
    let data = data
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(data)
        .trim_ascii();
    ensure!(!data.is_empty(), "模型服务返回空内容，请检查接口地址");
    if data.starts_with(b"<") {
        bail!("接口返回了网页，请检查地址是否缺少 /v1");
    }
    if data.starts_with(b"data:") || data.starts_with(b"event:") {
        bail!("流式响应标头异常，请关闭流式回答后重试");
    }
    let value: V = serde_json::from_slice(data)
        .map_err(|_| anyhow!("接口未返回有效的 JSON，请检查地址或代理设置"))?;
    check_service_error(&value)?;
    if value["choices"][0]["message"]["content"].as_str().is_none() {
        bail!("返回格式不兼容，请使用聊天补全接口");
    }
    Ok(text(&core("aiReply", value)?).to_owned())
}

impl Client {
    pub(super) async fn ai(&self, a: &V, testing: bool) -> Result<V> {
        let (url, key, body) = {
            let mut db = self.0.db.lock().await;
            if testing {
                db.ai_test_request(a)?
            } else {
                db.ai_request(a.clone())?
            }
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(if testing { 25 } else { 90 }))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| anyhow!("无法初始化网络连接，请检查系统设置"))?;
        let mut req = http.post(url).json(&body);
        if !key.is_empty() {
            req = req.bearer_auth(&key)
        }
        let started = Instant::now();
        let mut r = req.send().await.map_err(transport_error)?;
        let status = r.status();
        if !status.is_success() {
            bail!(
                "{}（HTTP {}）",
                status_message(status.as_u16()),
                status.as_u16()
            );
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
            while let Some(chunk) = r.chunk().await.map_err(transport_error)? {
                received += chunk.len();
                ensure!(received <= 8 * 1024 * 1024, "流式响应过大");
                let before = stream.length;
                stream.push(&chunk)?;
                if !testing
                    && stream.length > before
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
            while let Some(chunk) = r.chunk().await.map_err(transport_error)? {
                ensure!(data.len() + chunk.len() <= 524288, "AI 响应过大");
                data.extend_from_slice(&chunk)
            }
            parse_answer(&data)?
        };
        if testing {
            return Ok(
                json!({"event":"aiTest","ok":true,"elapsedMs":started.elapsed().as_millis(),"stream":is_stream}),
            );
        }
        Ok(json!({"event":"ai","text":redacted(&answer,&key,false)}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_show_chinese_guidance_without_echoing_raw_bodies() {
        for (body, hint) in [
            ("", "空内容"),
            ("  <html>secret</html>", "网页"),
            ("data: secret", "流式"),
            ("Bad Gateway secret", "JSON"),
            (
                r#"{"error":{"code":"invalid_api_key","message":"secret"}}"#,
                "密钥",
            ),
            (r#"{"error":{"code":"model_not_found"}}"#, "模型"),
            (r#"{"choices":[]}"#, "格式"),
        ] {
            let err = parse_answer(body.as_bytes()).unwrap_err().to_string();
            assert!(err.contains(hint), "{err}");
            assert!(!err.contains("secret"));
        }
        for (code, word) in [
            (301, "跳转"),
            (401, "认证"),
            (404, "模型"),
            (429, "额度"),
            (503, "服务"),
            (504, "超时"),
        ] {
            assert!(status_message(code).contains(word));
        }
        let mut stream = Stream::default();
        let err = stream.push(b"data: invalid\n\n").unwrap_err().to_string();
        assert!(err.contains("流式回答格式"));
    }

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
