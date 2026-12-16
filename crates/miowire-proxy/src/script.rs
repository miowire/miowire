//! Isolated, lazy-loaded `quickjs-jit` script sandbox for API pre/post hooks,
//! folder-inherited middleware scripts, Capture MITM rewrite/mock rules, full crypto/JWT,
//! dynamic mock generators, async `ctx.fetch` / `pm.sendRequest`, and compile-only validation.

use std::collections::BTreeMap;
use std::sync::Arc;

use rquickjs::{CatchResultExt, Context, Runtime};
use serde::{Deserialize, Serialize};
use crate::store::HeaderEntry;

mod crypto;
mod mock;
mod runtime;

#[allow(unused_imports)]
pub(crate) use mock::generate_uuid_v4;
pub use mock::resolve_dynamic_template_expr;
use runtime::{
    PRELUDE_JS, collect_sandbox_state, eval_async_user_script, format_caught_error,
    register_host_crypto, setup_runtime,
};

const MAX_MEMORY_BYTES: usize = 24 * 1024 * 1024;
const MAX_STACK_BYTES: usize = 512 * 1024;
const DEFAULT_SCRIPT_TIMEOUT_MS: u64 = 3000;
const MAX_FETCH_PER_SCRIPT: u32 = 8;

pub type ScriptHttpFetcher =
    Arc<dyn Fn(ScriptSubRequest) -> Result<ScriptSubResponse, String> + Send + Sync>;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptSubRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub timeout_ms: u64,
}

impl Default for ScriptSubRequest {
    fn default() -> Self {
        Self {
            method: "GET".to_owned(),
            url: String::new(),
            headers: Vec::new(),
            body: String::new(),
            timeout_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSubResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLogEntry {
    pub level: String,
    pub message: String,
    pub elapsed_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptAssertionEntry {
    pub name: String,
    pub passed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsSyntaxDiagnostic {
    pub line: u32,
    pub column: u32,
    pub message: String,
}

#[derive(Clone, Default)]
pub struct PreRequestScriptInput {
    pub script: String,
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub env: BTreeMap<String, String>,
    pub globals: BTreeMap<String, String>,
    pub timeout_ms: u64,
    pub fetcher: Option<ScriptHttpFetcher>,
}

#[derive(Debug, Clone)]
pub struct PreRequestScriptOutput {
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub env_updates: BTreeMap<String, Option<String>>,
    pub global_updates: BTreeMap<String, Option<String>>,
    pub logs: Vec<ScriptLogEntry>,
}

#[derive(Debug, Clone)]
pub struct PreRequestScriptError {
    pub message: String,
    pub logs: Vec<ScriptLogEntry>,
}

#[derive(Clone, Default)]
pub struct PostResponseScriptInput {
    pub script: String,
    pub request_method: String,
    pub request_url: String,
    pub request_headers: Vec<HeaderEntry>,
    pub request_body: String,
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u32,
    pub size_bytes: u64,
    pub response_headers: Vec<HeaderEntry>,
    pub response_cookies: Vec<HeaderEntry>,
    pub response_body: String,
    pub env: BTreeMap<String, String>,
    pub globals: BTreeMap<String, String>,
    pub timeout_ms: u64,
    pub fetcher: Option<ScriptHttpFetcher>,
}

#[derive(Debug, Clone)]
pub struct PostResponseScriptOutput {
    pub env_updates: BTreeMap<String, Option<String>>,
    pub global_updates: BTreeMap<String, Option<String>>,
    pub assertions: Vec<ScriptAssertionEntry>,
    pub logs: Vec<ScriptLogEntry>,
    pub script_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMockResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
}

#[derive(Clone, Default)]
pub struct CaptureRequestScriptInput {
    pub script: String,
    pub rule_name: String,
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub timeout_ms: u64,
    pub fetcher: Option<ScriptHttpFetcher>,
}

#[derive(Debug, Clone)]
pub struct CaptureRequestScriptOutput {
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub mock_response: Option<CaptureMockResponse>,
    pub logs: Vec<ScriptLogEntry>,
    pub script_error: Option<String>,
}

#[derive(Clone, Default)]
pub struct CaptureResponseScriptInput {
    pub script: String,
    pub rule_name: String,
    pub request_method: String,
    pub request_url: String,
    pub request_headers: Vec<HeaderEntry>,
    pub request_body: String,
    pub status: u16,
    pub status_text: String,
    pub response_headers: Vec<HeaderEntry>,
    pub response_body: String,
    pub timeout_ms: u64,
    pub fetcher: Option<ScriptHttpFetcher>,
}

#[derive(Debug, Clone)]
pub struct CaptureResponseScriptOutput {
    pub status: u16,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub body_modified: bool,
    pub logs: Vec<ScriptLogEntry>,
    pub script_error: Option<String>,
}

// ============================================================================
// Public Script Runners (Pre-Request, Post-Response, Capture Request/Response)
// ============================================================================

pub fn run_pre_request_script(
    input: PreRequestScriptInput,
) -> Result<PreRequestScriptOutput, PreRequestScriptError> {
    let trimmed = input.script.trim();
    if trimmed.is_empty() {
        return Ok(PreRequestScriptOutput {
            method: input.method,
            url: input.url,
            headers: input.headers,
            body: input.body,
            env_updates: BTreeMap::new(),
            global_updates: BTreeMap::new(),
            logs: Vec::new(),
        });
    }

    let (_rt, ctx, deadline) = setup_runtime(input.timeout_ms).map_err(|msg| PreRequestScriptError {
        message: msg,
        logs: Vec::new(),
    })?;

    let init_json = serde_json::json!({
        "phase": "pre",
        "env": input.env,
        "globals": input.globals,
        "request": {
            "method": input.method,
            "url": input.url,
            "headers": input.headers,
            "body": input.body,
        }
    })
    .to_string();

    ctx.with(|ctx| {
        if let Err(msg) = register_host_crypto(&ctx, deadline, input.fetcher.clone()) {
            return Err(PreRequestScriptError {
                message: msg,
                logs: Vec::new(),
            });
        }
        let bootstrap = format!("globalThis.__miowire_init__ = {init_json};\n{PRELUDE_JS}");
        if let Err(err) = ctx.eval::<(), _>(bootstrap).catch(&ctx) {
            return Err(PreRequestScriptError {
                message: format!("前置脚本沙箱初始化失败: {}", format_caught_error(err)),
                logs: Vec::new(),
            });
        }

        let wrapped = format!(
            "globalThis.__miowire_err__ = null;\n(async function () {{\n{}\n}})().then(function(){{}}, function(e){{ globalThis.__miowire_err__ = e; }});",
            input.script
        );
        let exec_res = eval_async_user_script(&ctx, &wrapped, deadline);
        let collected = collect_sandbox_state(&ctx);
        if let Err(msg) = exec_res {
            return Err(PreRequestScriptError {
                message: format!("前置脚本执行错误: {msg}"),
                logs: collected.map(|c| c.logs).unwrap_or_default(),
            });
        }

        let Some(data) = collected else {
            return Err(PreRequestScriptError {
                message: "无法读取前置脚本执行结果".to_owned(),
                logs: Vec::new(),
            });
        };

        Ok(PreRequestScriptOutput {
            method: data.request.method,
            url: data.request.url,
            headers: data.request.headers,
            body: data.request.body,
            env_updates: data.env_updates,
            global_updates: data.global_updates,
            logs: data.logs,
        })
    })
}

pub fn run_post_response_script(input: PostResponseScriptInput) -> PostResponseScriptOutput {
    let trimmed = input.script.trim();
    if trimmed.is_empty() {
        return PostResponseScriptOutput {
            env_updates: BTreeMap::new(),
            global_updates: BTreeMap::new(),
            assertions: Vec::new(),
            logs: Vec::new(),
            script_error: None,
        };
    }

    let (_rt, ctx, deadline) = match setup_runtime(input.timeout_ms) {
        Ok(pair) => pair,
        Err(msg) => {
            return PostResponseScriptOutput {
                env_updates: BTreeMap::new(),
                global_updates: BTreeMap::new(),
                assertions: Vec::new(),
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
    };

    let init_json = serde_json::json!({
        "phase": "post",
        "env": input.env,
        "globals": input.globals,
        "request": {
            "method": input.request_method,
            "url": input.request_url,
            "headers": input.request_headers,
            "body": input.request_body,
        },
        "response": {
            "status": input.status,
            "statusText": input.status_text,
            "durationMs": input.duration_ms,
            "sizeBytes": input.size_bytes,
            "headers": input.response_headers,
            "cookies": input.response_cookies,
            "body": input.response_body,
        }
    })
    .to_string();

    ctx.with(|ctx| {
        if let Err(msg) = register_host_crypto(&ctx, deadline, input.fetcher.clone()) {
            return PostResponseScriptOutput {
                env_updates: BTreeMap::new(),
                global_updates: BTreeMap::new(),
                assertions: Vec::new(),
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
        let bootstrap = format!("globalThis.__miowire_init__ = {init_json};\n{PRELUDE_JS}");
        if let Err(err) = ctx.eval::<(), _>(bootstrap).catch(&ctx) {
            return PostResponseScriptOutput {
                env_updates: BTreeMap::new(),
                global_updates: BTreeMap::new(),
                assertions: Vec::new(),
                logs: Vec::new(),
                script_error: Some(format!("后置脚本初始化失败: {}", format_caught_error(err))),
            };
        }

        let wrapped = format!(
            "globalThis.__miowire_err__ = null;\n(async function () {{\n{}\nawait __miowire_await_tests__();\n}})().then(function(){{}}, function(e){{ globalThis.__miowire_err__ = e; }});",
            input.script
        );
        let exec_res = eval_async_user_script(&ctx, &wrapped, deadline);
        let collected = collect_sandbox_state(&ctx);
        let script_error = exec_res.err().map(|e| format!("后置脚本执行错误: {e}"));

        if let Some(data) = collected {
            PostResponseScriptOutput {
                env_updates: data.env_updates,
                global_updates: data.global_updates,
                assertions: data.assertions,
                logs: data.logs,
                script_error,
            }
        } else {
            PostResponseScriptOutput {
                env_updates: BTreeMap::new(),
                global_updates: BTreeMap::new(),
                assertions: Vec::new(),
                logs: Vec::new(),
                script_error: script_error.or_else(|| Some("无法读取后置脚本输出".to_owned())),
            }
        }
    })
}

pub fn run_capture_request_script(input: CaptureRequestScriptInput) -> CaptureRequestScriptOutput {
    let trimmed = input.script.trim();
    if trimmed.is_empty() {
        return CaptureRequestScriptOutput {
            method: input.method,
            url: input.url,
            headers: input.headers,
            body: input.body,
            mock_response: None,
            logs: Vec::new(),
            script_error: None,
        };
    }

    let (_rt, ctx, deadline) = match setup_runtime(input.timeout_ms) {
        Ok(v) => v,
        Err(msg) => {
            return CaptureRequestScriptOutput {
                method: input.method,
                url: input.url,
                headers: input.headers,
                body: input.body,
                mock_response: None,
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
    };

    let init_json = serde_json::json!({
        "phase": "capture_request",
        "env": {},
        "globals": {},
        "request": {
            "method": input.method,
            "url": input.url,
            "headers": input.headers,
            "body": input.body,
        }
    })
    .to_string();

    ctx.with(|ctx| {
        if let Err(msg) = register_host_crypto(&ctx, deadline, input.fetcher.clone()) {
            return CaptureRequestScriptOutput {
                method: input.method,
                url: input.url,
                headers: input.headers,
                body: input.body,
                mock_response: None,
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
        let bootstrap = format!("globalThis.__miowire_init__ = {init_json};\n{PRELUDE_JS}");
        if let Err(err) = ctx.eval::<(), _>(bootstrap).catch(&ctx) {
            return CaptureRequestScriptOutput {
                method: input.method,
                url: input.url,
                headers: input.headers,
                body: input.body,
                mock_response: None,
                logs: Vec::new(),
                script_error: Some(format!("抓包脚本初始化失败: {}", format_caught_error(err))),
            };
        }

        let wrapped = format!(
            "globalThis.__miowire_err__ = null;\n(async function () {{\n{}\nif (typeof onRequest === \"function\") {{ await onRequest(ctx); }}\n}})().then(function(){{}}, function(e){{ globalThis.__miowire_err__ = e; }});",
            input.script
        );
        let exec_res = eval_async_user_script(&ctx, &wrapped, deadline);
        let collected = collect_sandbox_state(&ctx);
        let script_error = exec_res.err().map(|e| format!("[{}] {}", input.rule_name, e));

        if let Some(data) = collected {
            CaptureRequestScriptOutput {
                method: data.request.method,
                url: data.request.url,
                headers: data.request.headers,
                body: data.request.body,
                mock_response: data.mock_response,
                logs: data.logs,
                script_error,
            }
        } else {
            CaptureRequestScriptOutput {
                method: input.method,
                url: input.url,
                headers: input.headers,
                body: input.body,
                mock_response: None,
                logs: Vec::new(),
                script_error,
            }
        }
    })
}

pub fn run_capture_response_script(input: CaptureResponseScriptInput) -> CaptureResponseScriptOutput {
    let trimmed = input.script.trim();
    if trimmed.is_empty() {
        return CaptureResponseScriptOutput {
            status: input.status,
            headers: input.response_headers,
            body: input.response_body,
            body_modified: false,
            logs: Vec::new(),
            script_error: None,
        };
    }

    let (_rt, ctx, deadline) = match setup_runtime(input.timeout_ms) {
        Ok(v) => v,
        Err(msg) => {
            return CaptureResponseScriptOutput {
                status: input.status,
                headers: input.response_headers,
                body: input.response_body,
                body_modified: false,
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
    };

    let init_json = serde_json::json!({
        "phase": "capture_response",
        "env": {},
        "globals": {},
        "request": {
            "method": input.request_method,
            "url": input.request_url,
            "headers": input.request_headers,
            "body": input.request_body,
        },
        "response": {
            "status": input.status,
            "statusText": input.status_text,
            "durationMs": 0,
            "sizeBytes": input.response_body.len(),
            "headers": input.response_headers,
            "cookies": [],
            "body": input.response_body,
        }
    })
    .to_string();

    ctx.with(|ctx| {
        if let Err(msg) = register_host_crypto(&ctx, deadline, input.fetcher.clone()) {
            return CaptureResponseScriptOutput {
                status: input.status,
                headers: input.response_headers,
                body: input.response_body,
                body_modified: false,
                logs: Vec::new(),
                script_error: Some(msg),
            };
        }
        let bootstrap = format!("globalThis.__miowire_init__ = {init_json};\n{PRELUDE_JS}");
        if let Err(err) = ctx.eval::<(), _>(bootstrap).catch(&ctx) {
            return CaptureResponseScriptOutput {
                status: input.status,
                headers: input.response_headers,
                body: input.response_body,
                body_modified: false,
                logs: Vec::new(),
                script_error: Some(format!("抓包响应脚本初始化失败: {}", format_caught_error(err))),
            };
        }

        let wrapped = format!(
            "globalThis.__miowire_err__ = null;\n(async function () {{\n{}\nif (typeof onResponse === \"function\") {{ await onResponse(ctx); }}\n}})().then(function(){{}}, function(e){{ globalThis.__miowire_err__ = e; }});",
            input.script
        );
        let exec_res = eval_async_user_script(&ctx, &wrapped, deadline);
        let collected = collect_sandbox_state(&ctx);
        let script_error = exec_res.err().map(|e| format!("[{}] {}", input.rule_name, e));

        if let Some(data) = collected {
            if let Some(r) = data.response {
                return CaptureResponseScriptOutput {
                    status: r.status,
                    headers: r.headers,
                    body: r.body,
                    body_modified: r.body_modified,
                    logs: data.logs,
                    script_error,
                };
            }
            return CaptureResponseScriptOutput {
                status: input.status,
                headers: input.response_headers,
                body: input.response_body,
                body_modified: false,
                logs: data.logs,
                script_error,
            };
        }
        CaptureResponseScriptOutput {
            status: input.status,
            headers: input.response_headers,
            body: input.response_body,
            body_modified: false,
            logs: Vec::new(),
            script_error,
        }
    })
}

// ============================================================================
// Compile-Only QuickJS Syntax Validator (No Execution, Exact Line/Column)
// ============================================================================

fn parse_line_col_from_stack(stack: &str) -> (u32, u32) {
    if let Some(idx) = stack.find("script.js:") {
        let after = &stack[idx + "script.js:".len()..];
        let mut parts = after.split(|c: char| !c.is_ascii_digit());
        if let Some(line_s) = parts.next() {
            if let Ok(raw_line) = line_s.parse::<u32>() {
                // Wrapper starts with `(async function () {\n` on line 1, so user line 1 == wrapper line 2
                let line = raw_line.saturating_sub(2);
                let col = parts
                    .next()
                    .and_then(|s| s.parse::<u32>().ok())
                    .map(|c| c.saturating_sub(1))
                    .unwrap_or(0);
                return (line, col);
            }
        }
    }
    (0, 0)
}

/// Validates JavaScript syntax using QuickJS compiler only (no evaluation).
/// Returns 0-based `line` and `column` relative to the user's script text.
pub fn validate_js_script(script: &str) -> Option<JsSyntaxDiagnostic> {
    if script.trim().is_empty() {
        return None;
    }
    let wrapped = format!("(async function () {{\n{script}\n}})");
    let Ok(rt) = Runtime::new() else {
        return None;
    };
    rt.set_memory_limit(8 * 1024 * 1024);
    let Ok(ctx) = Context::full(&rt) else {
        return None;
    };
    ctx.with(|ctx| match ctx.compile(wrapped, "script.js", false).catch(&ctx) {
        Ok(()) => None,
        Err(caught) => match caught {
            rquickjs::CaughtError::Exception(ex) => {
                let message = ex.message().unwrap_or_else(|| "JS 语法错误".to_owned());
                let stack = ex.stack().unwrap_or_default();
                let (line, column) = parse_line_col_from_stack(&stack);
                Some(JsSyntaxDiagnostic {
                    line,
                    column,
                    message,
                })
            }
            rquickjs::CaughtError::Error(e) => Some(JsSyntaxDiagnostic {
                line: 0,
                column: 0,
                message: e.to_string(),
            }),
            rquickjs::CaughtError::Value(v) => Some(JsSyntaxDiagnostic {
                line: 0,
                column: 0,
                message: format!("{v:?}"),
            }),
        },
    })
}
