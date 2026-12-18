use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD as B64_URL};
use ring::hmac;
use rquickjs::function::Func;
use rquickjs::{CatchResultExt, Context, Exception, Runtime};
use serde::{Deserialize, Serialize};

use crate::store::HeaderEntry;
use super::crypto::{
    aes_decrypt_impl, aes_encrypt_impl, decode_hex_bytes, gzip_compress_impl, gzip_decompress_impl,
    hex_lower, hmac_md5_bytes, hmac_sha256_bytes, jwt_decode_json, jwt_sign_impl,
    jwt_verify_json, md5_bytes, md5_hex, pbkdf2_impl, percent_decode_str, percent_encode_str,
    ring_hmac_bytes, rsa_sign_sha256_impl, rsa_verify_sha256_impl, sha1_bytes, sha1_hex,
    sha256_bytes, sha256_hex, sha384_bytes, sha384_hex, sha512_bytes, sha512_hex,
};
use super::mock::{generate_uuid_v4, mock_generate, rand_hex_string};
use super::{
    CaptureMockResponse, DEFAULT_SCRIPT_TIMEOUT_MS, MAX_FETCH_PER_SCRIPT, MAX_MEMORY_BYTES,
    MAX_STACK_BYTES, ScriptAssertionEntry, ScriptHttpFetcher, ScriptLogEntry, ScriptSubRequest,
};

pub(super) const PRELUDE_JS: &str = concat!("\n", include_str!("prelude.js"));

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectedPayload {
    pub(super) request: CollectedRequest,
    pub(super) response: Option<CollectedCaptureResponse>,
    pub(super) mock_response: Option<CaptureMockResponse>,
    pub(super) env_updates: BTreeMap<String, Option<String>>,
    pub(super) global_updates: BTreeMap<String, Option<String>>,
    pub(super) assertions: Vec<ScriptAssertionEntry>,
    pub(super) logs: Vec<ScriptLogEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectedRequest {
    pub(super) method: String,
    pub(super) url: String,
    pub(super) body: String,
    pub(super) headers: Vec<HeaderEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectedCaptureResponse {
    pub(super) status: u16,
    pub(super) headers: Vec<HeaderEntry>,
    pub(super) body: String,
    pub(super) body_modified: bool,
}

pub(super) fn setup_runtime(timeout_ms: u64) -> Result<(Runtime, Context, Instant), String> {
    let rt = Runtime::new().map_err(|e| format!("初始化 QuickJS 运行时失败: {e}"))?;
    rt.set_memory_limit(MAX_MEMORY_BYTES);
    rt.set_max_stack_size(MAX_STACK_BYTES);
    let effective_ms = if timeout_ms == 0 {
        DEFAULT_SCRIPT_TIMEOUT_MS
    } else {
        timeout_ms.clamp(100, 15_000)
    };
    let deadline = Instant::now() + Duration::from_millis(effective_ms);
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));

    let ctx = Context::full(&rt).map_err(|e| format!("初始化 QuickJS 上下文失败: {e}"))?;
    Ok((rt, ctx, deadline))
}

fn host_ok<T: Serialize>(data: T) -> String {
    serde_json::json!({ "ok": true, "data": data }).to_string()
}

fn host_err(msg: impl Into<String>) -> String {
    serde_json::json!({ "ok": false, "error": msg.into() }).to_string()
}

fn host_result<T: Serialize>(res: Result<T, String>) -> String {
    match res {
        Ok(v) => host_ok(v),
        Err(e) => host_err(e),
    }
}

pub(super) fn register_host_crypto<'js>(
    ctx: &rquickjs::Ctx<'js>,
    deadline: Instant,
    fetcher: Option<ScriptHttpFetcher>,
) -> Result<(), String> {
    let g = ctx.globals();
    g.set("__mw_sha256", Func::from(|s: String| sha256_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha256 失败: {e}"))?;
    g.set(
        "__mw_sha256_b64",
        Func::from(|s: String| B64_STD.encode(sha256_bytes(s.as_bytes()))),
    )
    .map_err(|e| format!("绑定 __mw_sha256_b64 失败: {e}"))?;
    g.set("__mw_sha384", Func::from(|s: String| sha384_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha384 失败: {e}"))?;
    g.set(
        "__mw_sha384_b64",
        Func::from(|s: String| B64_STD.encode(sha384_bytes(s.as_bytes()))),
    )
    .map_err(|e| format!("绑定 __mw_sha384_b64 失败: {e}"))?;
    g.set("__mw_sha512", Func::from(|s: String| sha512_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha512 失败: {e}"))?;
    g.set(
        "__mw_sha512_b64",
        Func::from(|s: String| B64_STD.encode(sha512_bytes(s.as_bytes()))),
    )
    .map_err(|e| format!("绑定 __mw_sha512_b64 失败: {e}"))?;
    g.set("__mw_sha1", Func::from(|s: String| sha1_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha1 失败: {e}"))?;
    g.set(
        "__mw_sha1_b64",
        Func::from(|s: String| B64_STD.encode(sha1_bytes(s.as_bytes()))),
    )
    .map_err(|e| format!("绑定 __mw_sha1_b64 失败: {e}"))?;
    g.set("__mw_md5", Func::from(|s: String| md5_hex(&s)))
        .map_err(|e| format!("绑定 __mw_md5 失败: {e}"))?;
    g.set(
        "__mw_md5_b64",
        Func::from(|s: String| B64_STD.encode(md5_bytes(s.as_bytes()))),
    )
    .map_err(|e| format!("绑定 __mw_md5_b64 失败: {e}"))?;

    g.set(
        "__mw_hmac_md5",
        Func::from(|secret: String, msg: String| {
            hex_lower(&hmac_md5_bytes(secret.as_bytes(), msg.as_bytes()))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_md5 失败: {e}"))?;
    g.set(
        "__mw_hmac_md5_b64",
        Func::from(|secret: String, msg: String| {
            B64_STD.encode(hmac_md5_bytes(secret.as_bytes(), msg.as_bytes()))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_md5_b64 失败: {e}"))?;

    g.set(
        "__mw_hmac_sha1",
        Func::from(|secret: String, msg: String| {
            hex_lower(&ring_hmac_bytes(
                hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha1 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha1_b64",
        Func::from(|secret: String, msg: String| {
            B64_STD.encode(ring_hmac_bytes(
                hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha1_b64 失败: {e}"))?;

    g.set(
        "__mw_hmac_sha256",
        Func::from(|secret: String, msg: String| {
            hex_lower(&hmac_sha256_bytes(secret.as_bytes(), msg.as_bytes()))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha256 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha256_b64",
        Func::from(|secret: String, msg: String| {
            B64_STD.encode(hmac_sha256_bytes(secret.as_bytes(), msg.as_bytes()))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha256_b64 失败: {e}"))?;

    g.set(
        "__mw_hmac_sha384",
        Func::from(|secret: String, msg: String| {
            hex_lower(&ring_hmac_bytes(
                hmac::HMAC_SHA384,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha384 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha384_b64",
        Func::from(|secret: String, msg: String| {
            B64_STD.encode(ring_hmac_bytes(
                hmac::HMAC_SHA384,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha384_b64 失败: {e}"))?;

    g.set(
        "__mw_hmac_sha512",
        Func::from(|secret: String, msg: String| {
            hex_lower(&ring_hmac_bytes(
                hmac::HMAC_SHA512,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha512 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha512_b64",
        Func::from(|secret: String, msg: String| {
            B64_STD.encode(ring_hmac_bytes(
                hmac::HMAC_SHA512,
                secret.as_bytes(),
                msg.as_bytes(),
            ))
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha512_b64 失败: {e}"))?;

    g.set(
        "__mw_aes_enc",
        Func::from(|plain: String, key: String, opts: String| {
            host_result(aes_encrypt_impl(&plain, &key, &opts))
        }),
    )
    .map_err(|e| format!("绑定 __mw_aes_enc 失败: {e}"))?;
    g.set(
        "__mw_pbkdf2",
        Func::from(|password: String, salt: String, opts: String| {
            host_result(pbkdf2_impl(&password, &salt, &opts))
        }),
    )
    .map_err(|e| format!("绑定 __mw_pbkdf2 失败: {e}"))?;
    g.set(
        "__mw_gzip_compress",
        Func::from(|input: String, opts: String| host_result(gzip_compress_impl(&input, &opts))),
    )
    .map_err(|e| format!("绑定 __mw_gzip_compress 失败: {e}"))?;
    g.set(
        "__mw_gzip_decompress",
        Func::from(|input: String, opts: String| host_result(gzip_decompress_impl(&input, &opts))),
    )
    .map_err(|e| format!("绑定 __mw_gzip_decompress 失败: {e}"))?;
    g.set(
        "__mw_aes_dec",
        Func::from(|cipher: String, key: String, opts: String| {
            host_result(aes_decrypt_impl(&cipher, &key, &opts))
        }),
    )
    .map_err(|e| format!("绑定 __mw_aes_dec 失败: {e}"))?;

    g.set(
        "__mw_rsa_sign",
        Func::from(|pem: String, msg: String, enc: String| {
            host_result(rsa_sign_sha256_impl(&pem, &msg, &enc))
        }),
    )
    .map_err(|e| format!("绑定 __mw_rsa_sign 失败: {e}"))?;
    g.set(
        "__mw_rsa_verify",
        Func::from(|pem: String, msg: String, sig: String, enc: String| {
            host_result(rsa_verify_sha256_impl(&pem, &msg, &sig, &enc))
        }),
    )
    .map_err(|e| format!("绑定 __mw_rsa_verify 失败: {e}"))?;

    g.set(
        "__mw_jwt_decode",
        Func::from(|tok: String| match jwt_decode_json(&tok) {
            Ok(raw_json) => format!("{{\"ok\":true,\"data\":{raw_json}}}"),
            Err(e) => host_err(e),
        }),
    )
    .map_err(|e| format!("绑定 __mw_jwt_decode 失败: {e}"))?;
    g.set(
        "__mw_jwt_sign",
        Func::from(|payload: String, sec: String, opts: String| {
            host_result(jwt_sign_impl(&payload, &sec, &opts))
        }),
    )
    .map_err(|e| format!("绑定 __mw_jwt_sign 失败: {e}"))?;
    g.set(
        "__mw_jwt_verify",
        Func::from(|tok: String, sec: String| jwt_verify_json(&tok, &sec)),
    )
    .map_err(|e| format!("绑定 __mw_jwt_verify 失败: {e}"))?;

    g.set(
        "__mw_b64_enc",
        Func::from(|s: String| B64_STD.encode(s.as_bytes())),
    )
    .map_err(|e| format!("绑定 __mw_b64_enc 失败: {e}"))?;
    g.set(
        "__mw_b64_dec",
        Func::from(|s: String| match B64_STD.decode(s.trim()) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(_) => String::new(),
        }),
    )
    .map_err(|e| format!("绑定 __mw_b64_dec 失败: {e}"))?;
    g.set(
        "__mw_b64url_enc",
        Func::from(|s: String| B64_URL.encode(s.as_bytes())),
    )
    .map_err(|e| format!("绑定 __mw_b64url_enc 失败: {e}"))?;
    g.set(
        "__mw_b64url_dec",
        Func::from(|s: String| {
            match B64_URL.decode(s.trim().trim_end_matches('=')) {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => String::new(),
            }
        }),
    )
    .map_err(|e| format!("绑定 __mw_b64url_dec 失败: {e}"))?;
    g.set(
        "__mw_hex_enc",
        Func::from(|s: String| hex_lower(s.as_bytes())),
    )
    .map_err(|e| format!("绑定 __mw_hex_enc 失败: {e}"))?;
    g.set(
        "__mw_hex_dec",
        Func::from(|s: String| {
            host_result(
                decode_hex_bytes(&s).map(|b| String::from_utf8_lossy(&b).into_owned()),
            )
        }),
    )
    .map_err(|e| format!("绑定 __mw_hex_dec 失败: {e}"))?;
    g.set("__mw_url_enc", Func::from(|s: String| percent_encode_str(&s)))
        .map_err(|e| format!("绑定 __mw_url_enc 失败: {e}"))?;
    g.set("__mw_url_dec", Func::from(|s: String| percent_decode_str(&s)))
        .map_err(|e| format!("绑定 __mw_url_dec 失败: {e}"))?;
    g.set(
        "__mw_rand_bytes",
        Func::from(|n: i32| rand_hex_string(n.clamp(1, 128) as usize)),
    )
    .map_err(|e| format!("绑定 __mw_rand_bytes 失败: {e}"))?;
    g.set("__mw_uuid", Func::from(|| generate_uuid_v4()))
        .map_err(|e| format!("绑定 __mw_uuid 失败: {e}"))?;

    g.set(
        "__mw_mock",
        Func::from(|kind: String, a1: i64, a2: i64| {
            let arg1 = if kind == "randomInt" {
                Some(a1)
            } else if (kind == "randomString" || kind == "randomHex") && a1 > 0 {
                Some(a1)
            } else {
                None
            };
            let arg2 = if kind == "randomInt" { Some(a2) } else { None };
            mock_generate(&kind, arg1, arg2).unwrap_or_default()
        }),
    )
    .map_err(|e| format!("绑定 __mw_mock 失败: {e}"))?;

    g.set(
        "__mw_sleep",
        Func::from(move |ms: u32| {
            let target = (Instant::now() + Duration::from_millis(ms as u64)).min(deadline);
            while Instant::now() < target {
                let remain = target.saturating_duration_since(Instant::now());
                std::thread::sleep(remain.min(Duration::from_millis(20)));
            }
        }),
    )
    .map_err(|e| format!("绑定 __mw_sleep 失败: {e}"))?;

    let fetch_count = Arc::new(AtomicU64::new(0));
    g.set(
        "__mw_fetch",
        Func::from(move |req_json: String| {
            let Some(ref cb) = fetcher else {
                return host_err("当前沙箱环境未挂载 HTTP 子请求能力");
            };
            let used = fetch_count.fetch_add(1, Ordering::Relaxed) + 1;
            if used > MAX_FETCH_PER_SCRIPT as u64 {
                return host_err(format!("单次脚本最多发起 {MAX_FETCH_PER_SCRIPT} 次 ctx.fetch 子请求"));
            }
            let mut sub_req: ScriptSubRequest = match serde_json::from_str(&req_json) {
                Ok(v) => v,
                Err(e) => return host_err(format!("ctx.fetch 参数解析失败: {e}")),
            };
            let remain_ms = deadline
                .saturating_duration_since(Instant::now())
                .as_millis() as u64;
            if remain_ms < 50 {
                return host_err("脚本剩余超时时间不足，已取消 ctx.fetch");
            }
            sub_req.timeout_ms = if sub_req.timeout_ms == 0 {
                remain_ms.min(5000)
            } else {
                sub_req.timeout_ms.min(remain_ms)
            };
            host_result(cb(sub_req))
        }),
    )
    .map_err(|e| format!("绑定 __mw_fetch 失败: {e}"))?;

    Ok(())
}

pub(super) fn adjust_wrapper_line_refs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest.find("script.js:") {
        out.push_str(&rest[..pos + "script.js:".len()]);
        rest = &rest[pos + "script.js:".len()..];
        let digits_len = rest
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .count();
        if digits_len > 0 {
            if let Ok(line_num) = rest[..digits_len].parse::<u32>() {
                out.push_str(&line_num.saturating_sub(1).max(1).to_string());
                rest = &rest[digits_len..];
                continue;
            }
        }
    }
    out.push_str(rest);
    out
}

pub(super) fn format_caught_error(err: rquickjs::CaughtError<'_>) -> String {
    match err {
        rquickjs::CaughtError::Exception(ex) => {
            let msg = ex.message().unwrap_or_default();
            let stack = adjust_wrapper_line_refs(&ex.stack().unwrap_or_default());
            if msg.is_empty() && stack.is_empty() {
                "脚本执行异常".to_owned()
            } else if stack.is_empty() {
                msg
            } else {
                format!("{msg}\n{stack}")
            }
        }
        rquickjs::CaughtError::Value(val) => format!("脚本抛出异常: {val:?}"),
        rquickjs::CaughtError::Error(e) => {
            let text = e.to_string();
            if text.to_ascii_lowercase().contains("interrupt") {
                "脚本执行超时被强制中断（请检查是否存在死循环）".to_owned()
            } else {
                text
            }
        }
    }
}

fn format_exception_obj(ex: &Exception<'_>) -> String {
    let msg = ex.message().unwrap_or_else(|| "脚本执行异常".to_owned());
    let stack = adjust_wrapper_line_refs(&ex.stack().unwrap_or_default());
    if stack.trim().is_empty() {
        msg
    } else {
        format!("{msg}\n{stack}")
    }
}

pub(super) fn collect_sandbox_state<'js>(ctx: &rquickjs::Ctx<'js>) -> Option<CollectedPayload> {
    let raw: String = ctx.eval("__miowire_collect__()").ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn eval_async_user_script<'js>(
    ctx: &rquickjs::Ctx<'js>,
    wrapped_source: &str,
    deadline: Instant,
) -> Result<(), String> {
    let mut opts = rquickjs::context::EvalOptions::default();
    opts.strict = false;
    opts.filename = Some("script.js".to_owned());

    ctx.eval_with_options::<(), _>(wrapped_source, opts)
        .catch(ctx)
        .map_err(format_caught_error)?;

    loop {
        if Instant::now() >= deadline {
            return Err("脚本执行超时被强制中断（请检查是否存在死循环或未结束的异步任务）".to_owned());
        }
        if !ctx.execute_pending_job() {
            break;
        }
    }

    let g = ctx.globals();
    if let Ok(err_val) = g.get::<_, rquickjs::Value<'js>>("__miowire_err__") {
        if !err_val.is_null() && !err_val.is_undefined() {
            if let Some(ex) = err_val.clone().into_object().and_then(Exception::from_object) {
                return Err(format_exception_obj(&ex));
            }
            if let Ok(s) = err_val.get::<String>() {
                return Err(s);
            }
            return Err(format!("脚本异步执行异常: {err_val:?}"));
        }
    }
    Ok(())
}

