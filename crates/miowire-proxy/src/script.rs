//! Isolated, lazy-loaded `quickjs-jit` script sandbox for API pre-request signing,
//! post-response variable extraction / assertions, and shared console logging.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use rquickjs::function::Func;
use rquickjs::{CatchResultExt, Context, Runtime};
use serde::{Deserialize, Serialize};
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha256;

use crate::store::HeaderEntry;

const MAX_MEMORY_BYTES: usize = 16 * 1024 * 1024;
const MAX_STACK_BYTES: usize = 512 * 1024;
const DEFAULT_SCRIPT_TIMEOUT_MS: u64 = 3000;

static UUID_SEQ: AtomicU64 = AtomicU64::new(1);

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

#[derive(Debug, Clone)]
pub struct PreRequestScriptInput {
    pub script: String,
    pub method: String,
    pub url: String,
    pub headers: Vec<HeaderEntry>,
    pub body: String,
    pub env: BTreeMap<String, String>,
    pub globals: BTreeMap<String, String>,
    pub timeout_ms: u64,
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

#[derive(Debug, Clone)]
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
}

#[derive(Debug, Clone)]
pub struct PostResponseScriptOutput {
    pub env_updates: BTreeMap<String, Option<String>>,
    pub global_updates: BTreeMap<String, Option<String>>,
    pub assertions: Vec<ScriptAssertionEntry>,
    pub logs: Vec<ScriptLogEntry>,
    pub script_error: Option<String>,
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

pub(crate) fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex_lower(&h.finalize())
}

pub(crate) fn sha1_hex(input: &str) -> String {
    let mut h = Sha1::new();
    h.update(input.as_bytes());
    hex_lower(&h.finalize())
}

pub(crate) fn hmac_sha256_bytes(secret: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut key_block = [0u8; 64];
    if secret.len() > 64 {
        let mut h = Sha256::new();
        h.update(secret);
        let d = h.finalize();
        key_block[..32].copy_from_slice(&d);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

/// Pure-Rust RFC 1321 MD5 digest (hex lowercase).
pub(crate) fn md5_hex(input: &str) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];
    let mut data = input.as_bytes().to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    data.push(0x80);
    while (data.len() % 64) != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) = (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    for chunk in data.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            let b = &chunk[i * 4..i * 4 + 4];
            m[i] = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = if i < 16 {
                ((b & c) | ((!b) & d), i)
            } else if i < 32 {
                ((d & b) | ((!d) & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | (!d)), (7 * i) % 16)
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    hex_lower(&out)
}

pub(crate) fn generate_uuid_v4() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = UUID_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut s1 = (nanos as u64) ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let mut s2 = ((nanos >> 64) as u64) ^ (std::process::id() as u64).wrapping_shl(32) ^ seq;
    let splitmix = |x: &mut u64| -> u64 {
        *x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = *x;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    };
    let a = splitmix(&mut s1).to_be_bytes();
    let b = splitmix(&mut s2).to_be_bytes();
    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&a);
    bytes[8..].copy_from_slice(&b);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

const PRELUDE_JS: &str = r##"
(function () {
  var init = globalThis.__miowire_init__;
  delete globalThis.__miowire_init__;

  var startedAt = Date.now();
  var logs = [];
  var totalLogBytes = 0;

  function formatArg(v) {
    if (v === null) return "null";
    if (v === undefined) return "undefined";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    try {
      return JSON.stringify(v, null, 2);
    } catch (_e) {
      return String(v);
    }
  }

  function pushLog(level, args) {
    if (logs.length >= 200 || totalLogBytes >= 65536) return;
    var parts = [];
    for (var i = 0; i < args.length; i++) parts.push(formatArg(args[i]));
    var msg = parts.join(" ");
    if (msg.length > 4096) msg = msg.slice(0, 4096) + "...";
    totalLogBytes += msg.length;
    logs.push({ level: level, message: msg, elapsedMs: Math.max(0, Date.now() - startedAt) });
  }

  globalThis.console = {
    log: function () { pushLog("log", arguments); },
    info: function () { pushLog("info", arguments); },
    warn: function () { pushLog("warn", arguments); },
    error: function () { pushLog("error", arguments); },
    debug: function () { pushLog("debug", arguments); },
  };

  function makeStore(initialMap) {
    var data = Object.assign({}, initialMap || {});
    var updates = {};
    return {
      get: function (k) {
        var key = String(k);
        return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined;
      },
      set: function (k, v) {
        var key = String(k);
        var val = v === undefined || v === null ? "" : String(v);
        data[key] = val;
        updates[key] = val;
      },
      unset: function (k) {
        var key = String(k);
        delete data[key];
        updates[key] = null;
      },
      has: function (k) {
        return Object.prototype.hasOwnProperty.call(data, String(k));
      },
      toObject: function () {
        return Object.assign({}, data);
      },
      __updates: function () {
        return updates;
      },
    };
  }

  var envStore = makeStore(init.env);
  var globalStore = makeStore(init.globals);

  var cryptoApi = {
    sha256: function (s) { return __mw_sha256(String(s == null ? "" : s)); },
    sha1: function (s) { return __mw_sha1(String(s == null ? "" : s)); },
    md5: function (s) { return __mw_md5(String(s == null ? "" : s)); },
    hmacSha256: function (secret, msg) { return __mw_hmac_sha256(String(secret == null ? "" : secret), String(msg == null ? "" : msg)); },
    hmacSha256Base64: function (secret, msg) { return __mw_hmac_sha256_b64(String(secret == null ? "" : secret), String(msg == null ? "" : msg)); },
    base64Encode: function (s) { return __mw_b64_enc(String(s == null ? "" : s)); },
    base64Decode: function (s) { return __mw_b64_dec(String(s == null ? "" : s)); },
    uuid: function () { return __mw_uuid(); },
  };

  globalThis.btoa = function (s) { return cryptoApi.base64Encode(s); };
  globalThis.atob = function (s) { return cryptoApi.base64Decode(s); };

  function makeHeaders(list, mutable) {
    var items = [];
    for (var i = 0; i < (list || []).length; i++) {
      items.push({ name: String(list[i].name || ""), value: String(list[i].value || "") });
    }
    return {
      get: function (name) {
        var target = String(name).toLowerCase();
        for (var i = 0; i < items.length; i++) {
          if (items[i].name.toLowerCase() === target) return items[i].value;
        }
        return undefined;
      },
      has: function (name) {
        return this.get(name) !== undefined;
      },
      set: function (name, value) {
        if (!mutable) return;
        var key = String(name);
        var lower = key.toLowerCase();
        var next = [];
        var replaced = false;
        for (var i = 0; i < items.length; i++) {
          if (items[i].name.toLowerCase() === lower) {
            if (!replaced) {
              next.push({ name: key, value: String(value) });
              replaced = true;
            }
          } else {
            next.push(items[i]);
          }
        }
        if (!replaced) next.push({ name: key, value: String(value) });
        items = next;
      },
      add: function (name, value) {
        if (!mutable) return;
        items.push({ name: String(name), value: String(value) });
      },
      remove: function (name) {
        if (!mutable) return;
        var lower = String(name).toLowerCase();
        items = items.filter(function (h) { return h.name.toLowerCase() !== lower; });
      },
      toObject: function () {
        var out = {};
        for (var i = 0; i < items.length; i++) out[items[i].name] = items[i].value;
        return out;
      },
      __list: function () {
        return items;
      },
    };
  }

  function parseQuery(urlStr) {
    var qIdx = urlStr.indexOf("?");
    if (qIdx < 0) return [];
    var hIdx = urlStr.indexOf("#", qIdx);
    var q = hIdx >= 0 ? urlStr.slice(qIdx + 1, hIdx) : urlStr.slice(qIdx + 1);
    if (!q) return [];
    var pairs = q.split("&");
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      var eq = pairs[i].indexOf("=");
      if (eq < 0) out.push({ name: pairs[i], value: "" });
      else out.push({ name: pairs[i].slice(0, eq), value: pairs[i].slice(eq + 1) });
    }
    return out;
  }

  function writeQuery(urlStr, rows) {
    var qIdx = urlStr.indexOf("?");
    var hIdx = urlStr.indexOf("#");
    var baseEnd = qIdx >= 0 ? qIdx : (hIdx >= 0 ? hIdx : urlStr.length);
    var base = urlStr.slice(0, baseEnd);
    var frag = hIdx >= 0 ? urlStr.slice(hIdx) : "";
    if (!rows.length) return base + frag;
    var parts = [];
    for (var i = 0; i < rows.length; i++) {
      parts.push(rows[i].name + "=" + rows[i].value);
    }
    return base + "?" + parts.join("&") + frag;
  }

  var reqHeaders = makeHeaders(init.request.headers, init.phase === "pre");
  var reqObj = {
    method: String(init.request.method || "GET"),
    url: String(init.request.url || ""),
    body: String(init.request.body || ""),
    headers: reqHeaders,
    query: {
      get: function (k) {
        var rows = parseQuery(reqObj.url);
        for (var i = 0; i < rows.length; i++) if (rows[i].name === String(k)) return rows[i].value;
        return undefined;
      },
      set: function (k, v) {
        if (init.phase !== "pre") return;
        var rows = parseQuery(reqObj.url);
        var found = false;
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].name === String(k)) {
            rows[i].value = String(v);
            found = true;
            break;
          }
        }
        if (!found) rows.push({ name: String(k), value: String(v) });
        reqObj.url = writeQuery(reqObj.url, rows);
      },
      remove: function (k) {
        if (init.phase !== "pre") return;
        var rows = parseQuery(reqObj.url).filter(function (r) { return r.name !== String(k); });
        reqObj.url = writeQuery(reqObj.url, rows);
      },
      toObject: function () {
        var out = {};
        var rows = parseQuery(reqObj.url);
        for (var i = 0; i < rows.length; i++) out[rows[i].name] = rows[i].value;
        return out;
      },
    },
  };

  var assertions = [];

  function deepEqual(a, b) {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== typeof b) return false;
    if (typeof a !== "object") return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      var k = ka[i];
      if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }

  function makeExpect(actual, negated) {
    function check(cond, msg) {
      if (negated ? cond : !cond) throw new Error(msg);
    }
    var api = {
      toBe: function (exp) {
        check(actual === exp, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be " + formatArg(exp));
      },
      toEqual: function (exp) {
        check(deepEqual(actual, exp), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to equal " + formatArg(exp));
      },
      toBeTruthy: function () {
        check(Boolean(actual), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be truthy");
      },
      toBeFalsy: function () {
        check(!actual, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be falsy");
      },
      toBeNull: function () {
        check(actual === null, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be null");
      },
      toBeDefined: function () {
        check(actual !== undefined, "Expected value" + (negated ? " not" : "") + " to be defined");
      },
      toContain: function (item) {
        var ok = false;
        if (typeof actual === "string") ok = actual.indexOf(String(item)) >= 0;
        else if (Array.isArray(actual)) ok = actual.indexOf(item) >= 0;
        check(ok, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to contain " + formatArg(item));
      },
      toHaveProperty: function (prop, val) {
        var has = actual != null && typeof actual === "object" && Object.prototype.hasOwnProperty.call(actual, prop);
        var ok = arguments.length >= 2 ? (has && deepEqual(actual[prop], val)) : has;
        check(ok, "Expected object" + (negated ? " not" : "") + " to have property " + String(prop));
      },
      toBeGreaterThan: function (n) {
        check(Number(actual) > Number(n), "Expected " + actual + (negated ? " not" : "") + " > " + n);
      },
      toBeLessThan: function (n) {
        check(Number(actual) < Number(n), "Expected " + actual + (negated ? " not" : "") + " < " + n);
      },
      toBeGreaterThanOrEqual: function (n) {
        check(Number(actual) >= Number(n), "Expected " + actual + (negated ? " not" : "") + " >= " + n);
      },
      toBeLessThanOrEqual: function (n) {
        check(Number(actual) <= Number(n), "Expected " + actual + (negated ? " not" : "") + " <= " + n);
      },
      toMatch: function (re) {
        var r = re instanceof RegExp ? re : new RegExp(String(re));
        check(r.test(String(actual)), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to match " + String(r));
      },
    };
    if (!negated) api.not = makeExpect(actual, true);
    return api;
  }

  function runTest(name, fn) {
    try {
      fn();
      assertions.push({ name: String(name), passed: true, error: null });
    } catch (err) {
      assertions.push({ name: String(name), passed: false, error: err && err.message ? String(err.message) : String(err) });
    }
  }

  var respObj = null;
  if (init.phase === "post" && init.response) {
    var respHeaders = makeHeaders(init.response.headers, false);
    var respCookies = makeHeaders(init.response.cookies, false);
    var rawBody = String(init.response.body || "");
    var parsedJsonCache = undefined;
    var parsedJsonLoaded = false;
    respObj = {
      status: init.response.status,
      code: init.response.status,
      statusText: init.response.statusText,
      durationMs: init.response.durationMs,
      responseTime: init.response.durationMs,
      sizeBytes: init.response.sizeBytes,
      body: rawBody,
      text: function () { return rawBody; },
      json: function () {
        if (!parsedJsonLoaded) {
          parsedJsonLoaded = true;
          parsedJsonCache = JSON.parse(rawBody);
        }
        return parsedJsonCache;
      },
      headers: respHeaders,
      cookies: respCookies,
    };
  }

  var ctx = {
    env: envStore,
    globals: globalStore,
    crypto: cryptoApi,
    request: reqObj,
    response: respObj,
    test: runTest,
    expect: function (v) { return makeExpect(v, false); },
  };

  var pm = {
    environment: envStore,
    globals: globalStore,
    variables: {
      get: function (k) {
        var ev = envStore.get(k);
        return ev !== undefined ? ev : globalStore.get(k);
      },
    },
    request: reqObj,
    response: respObj,
    test: runTest,
    expect: function (v) { return makeExpect(v, false); },
  };

  globalThis.ctx = ctx;
  globalThis.pm = pm;
  globalThis.__miowire_collect__ = function () {
    return JSON.stringify({
      request: {
        method: String(reqObj.method || "GET"),
        url: String(reqObj.url || ""),
        body: String(reqObj.body == null ? "" : reqObj.body),
        headers: reqHeaders.__list(),
      },
      envUpdates: envStore.__updates(),
      globalUpdates: globalStore.__updates(),
      assertions: assertions,
      logs: logs,
    });
  };
})();
"##;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectedPayload {
    request: CollectedRequest,
    env_updates: BTreeMap<String, Option<String>>,
    global_updates: BTreeMap<String, Option<String>>,
    assertions: Vec<ScriptAssertionEntry>,
    logs: Vec<ScriptLogEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectedRequest {
    method: String,
    url: String,
    body: String,
    headers: Vec<HeaderEntry>,
}

fn setup_runtime(timeout_ms: u64) -> Result<(Runtime, Context), String> {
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
    Ok((rt, ctx))
}

fn register_host_crypto<'js>(ctx: &rquickjs::Ctx<'js>) -> Result<(), String> {
    let g = ctx.globals();
    g.set("__mw_sha256", Func::from(|s: String| sha256_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha256 失败: {e}"))?;
    g.set("__mw_sha1", Func::from(|s: String| sha1_hex(&s)))
        .map_err(|e| format!("绑定 __mw_sha1 失败: {e}"))?;
    g.set("__mw_md5", Func::from(|s: String| md5_hex(&s)))
        .map_err(|e| format!("绑定 __mw_md5 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha256",
        Func::from(|secret: String, msg: String| {
            let mac = hmac_sha256_bytes(secret.as_bytes(), msg.as_bytes());
            hex_lower(&mac)
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha256 失败: {e}"))?;
    g.set(
        "__mw_hmac_sha256_b64",
        Func::from(|secret: String, msg: String| {
            let mac = hmac_sha256_bytes(secret.as_bytes(), msg.as_bytes());
            base64::engine::general_purpose::STANDARD.encode(mac)
        }),
    )
    .map_err(|e| format!("绑定 __mw_hmac_sha256_b64 失败: {e}"))?;
    g.set(
        "__mw_b64_enc",
        Func::from(|s: String| base64::engine::general_purpose::STANDARD.encode(s.as_bytes())),
    )
    .map_err(|e| format!("绑定 __mw_b64_enc 失败: {e}"))?;
    g.set(
        "__mw_b64_dec",
        Func::from(|s: String| match base64::engine::general_purpose::STANDARD.decode(s.trim()) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(_) => String::new(),
        }),
    )
    .map_err(|e| format!("绑定 __mw_b64_dec 失败: {e}"))?;
    g.set("__mw_uuid", Func::from(|| generate_uuid_v4()))
        .map_err(|e| format!("绑定 __mw_uuid 失败: {e}"))?;
    Ok(())
}

fn format_caught_error(err: rquickjs::CaughtError<'_>) -> String {
    match err {
        rquickjs::CaughtError::Exception(ex) => {
            let msg = ex.message().unwrap_or_default();
            let stack = ex.stack().unwrap_or_default();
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

fn collect_sandbox_state<'js>(ctx: &rquickjs::Ctx<'js>) -> Option<CollectedPayload> {
    let raw: String = ctx.eval("__miowire_collect__()").ok()?;
    serde_json::from_str(&raw).ok()
}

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

    let (_rt, ctx) = setup_runtime(input.timeout_ms).map_err(|msg| PreRequestScriptError {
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
        if let Err(msg) = register_host_crypto(&ctx) {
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

        let exec_res = ctx.eval::<(), _>(trimmed).catch(&ctx);
        let collected = collect_sandbox_state(&ctx);
        if let Err(err) = exec_res {
            return Err(PreRequestScriptError {
                message: format!("前置脚本执行错误: {}", format_caught_error(err)),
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

    let (_rt, ctx) = match setup_runtime(input.timeout_ms) {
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
        if let Err(msg) = register_host_crypto(&ctx) {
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

        let exec_res = ctx.eval::<(), _>(trimmed).catch(&ctx);
        let collected = collect_sandbox_state(&ctx);
        let script_error = exec_res
            .err()
            .map(|e| format!("后置脚本执行错误: {}", format_caught_error(e)));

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
