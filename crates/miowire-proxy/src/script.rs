//! Isolated, lazy-loaded `quickjs-jit` script sandbox for API pre/post hooks,
//! folder-inherited middleware scripts, Capture MITM rewrite/mock rules, full crypto/JWT,
//! dynamic mock generators, async `ctx.fetch` / `pm.sendRequest`, and compile-only validation.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD as B64_URL};
use ring::aead::{AES_128_GCM, AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::hmac;
use ring::rand::SystemRandom;
use ring::signature::{
    RSA_PKCS1_2048_8192_SHA256, RSA_PKCS1_SHA256, RsaKeyPair, UnparsedPublicKey,
};
use rquickjs::function::Func;
use rquickjs::{CatchResultExt, Context, Exception, Runtime};
use serde::{Deserialize, Serialize};
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::{Sha256, Sha512};

use crate::store::HeaderEntry;

const MAX_MEMORY_BYTES: usize = 24 * 1024 * 1024;
const MAX_STACK_BYTES: usize = 512 * 1024;
const DEFAULT_SCRIPT_TIMEOUT_MS: u64 = 3000;
const MAX_FETCH_PER_SCRIPT: u32 = 8;

static UUID_SEQ: AtomicU64 = AtomicU64::new(1);
static RAND_SEQ: AtomicU64 = AtomicU64::new(1);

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
// Crypto, Hashing, Symmetric AES-CBC/GCM, RSA-SHA256 & JWT Helpers
// ============================================================================

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn decode_hex_bytes(input: &str) -> Result<Vec<u8>, String> {
    let clean: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.len() % 2 != 0 {
        return Err("Hex 长度必须为偶数".to_owned());
    }
    let bytes = clean.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for i in (0..bytes.len()).step_by(2) {
        let pair = std::str::from_utf8(&bytes[i..i + 2]).map_err(|_| "无效 Hex 字符".to_owned())?;
        let val = u8::from_str_radix(pair, 16).map_err(|_| format!("无效 Hex 字节 `{pair}`"))?;
        out.push(val);
    }
    Ok(out)
}

fn decode_encoded_bytes(input: &str, encoding: &str) -> Result<Vec<u8>, String> {
    match encoding.trim().to_ascii_lowercase().as_str() {
        "" | "utf8" | "utf-8" | "text" => Ok(input.as_bytes().to_vec()),
        "hex" => decode_hex_bytes(input),
        "base64" | "b64" => B64_STD
            .decode(input.trim())
            .map_err(|e| format!("Base64 解码失败: {e}")),
        "base64url" | "b64url" => B64_URL
            .decode(input.trim().trim_end_matches('='))
            .map_err(|e| format!("Base64URL 解码失败: {e}")),
        other => Err(format!("不支持的输入编码 `{other}`")),
    }
}

fn encode_bytes_with(bytes: &[u8], encoding: &str) -> Result<String, String> {
    match encoding.trim().to_ascii_lowercase().as_str() {
        "" | "base64" | "b64" => Ok(B64_STD.encode(bytes)),
        "base64url" | "b64url" => Ok(B64_URL.encode(bytes)),
        "hex" => Ok(hex_lower(bytes)),
        "utf8" | "utf-8" | "text" => Ok(String::from_utf8_lossy(bytes).into_owned()),
        other => Err(format!("不支持的输出编码 `{other}`")),
    }
}

pub(crate) fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(input);
    h.finalize().into()
}

pub(crate) fn sha512_bytes(input: &[u8]) -> [u8; 64] {
    let mut h = Sha512::new();
    h.update(input);
    h.finalize().into()
}

pub(crate) fn sha1_bytes(input: &[u8]) -> [u8; 20] {
    let mut h = Sha1::new();
    h.update(input);
    h.finalize().into()
}

pub(crate) fn sha256_hex(input: &str) -> String {
    hex_lower(&sha256_bytes(input.as_bytes()))
}

pub(crate) fn sha512_hex(input: &str) -> String {
    hex_lower(&sha512_bytes(input.as_bytes()))
}

pub(crate) fn sha1_hex(input: &str) -> String {
    hex_lower(&sha1_bytes(input.as_bytes()))
}

pub(crate) fn md5_bytes(input: &[u8]) -> [u8; 16] {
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
    let mut data = input.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    data.push(0x80);
    while (data.len() % 64) != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) =
        (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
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
    out
}

/// Pure-Rust RFC 1321 MD5 digest (hex lowercase).
pub(crate) fn md5_hex(input: &str) -> String {
    hex_lower(&md5_bytes(input.as_bytes()))
}

fn hmac_md5_bytes(secret: &[u8], msg: &[u8]) -> [u8; 16] {
    let mut key_block = [0u8; 64];
    if secret.len() > 64 {
        let d = md5_bytes(secret);
        key_block[..16].copy_from_slice(&d);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = md5_bytes(&inner);

    let mut outer = Vec::with_capacity(64 + 16);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    md5_bytes(&outer)
}

fn ring_hmac_bytes(alg: hmac::Algorithm, secret: &[u8], msg: &[u8]) -> Vec<u8> {
    let key = hmac::Key::new(alg, secret);
    hmac::sign(&key, msg).as_ref().to_vec()
}

pub(crate) fn hmac_sha256_bytes(secret: &[u8], msg: &[u8]) -> [u8; 32] {
    let tag = ring_hmac_bytes(hmac::HMAC_SHA256, secret, msg);
    let mut out = [0u8; 32];
    out.copy_from_slice(&tag);
    out
}

fn percent_encode_str(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

fn percent_decode_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---- NIST FIPS-197 AES-128 / 192 / 256 Block Cipher + CBC PKCS#7 ----

const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

const AES_RCON: [u8; 11] = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

#[inline]
fn xtime(x: u8) -> u8 {
    (x << 1) ^ (((x >> 7) & 1) * 0x1b)
}

#[inline]
fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        a = xtime(a);
        b >>= 1;
    }
    p
}

fn aes_key_expansion(key: &[u8]) -> Result<(usize, Vec<[u8; 16]>), String> {
    let (nk, nr) = match key.len() {
        16 => (4, 10),
        24 => (6, 12),
        32 => (8, 14),
        len => {
            return Err(format!(
                "AES 密钥长度必须为 16 (AES-128)、24 (AES-192) 或 32 (AES-256) 字节，当前 {len} 字节"
            ));
        }
    };
    let total_words = 4 * (nr + 1);
    let mut w = vec![[0u8; 4]; total_words];
    for i in 0..nk {
        w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]];
    }
    for i in nk..total_words {
        let mut temp = w[i - 1];
        if i % nk == 0 {
            temp = [
                AES_SBOX[temp[1] as usize] ^ AES_RCON[i / nk],
                AES_SBOX[temp[2] as usize],
                AES_SBOX[temp[3] as usize],
                AES_SBOX[temp[0] as usize],
            ];
        } else if nk > 6 && i % nk == 4 {
            temp = [
                AES_SBOX[temp[0] as usize],
                AES_SBOX[temp[1] as usize],
                AES_SBOX[temp[2] as usize],
                AES_SBOX[temp[3] as usize],
            ];
        }
        for c in 0..4 {
            w[i][c] = w[i - nk][c] ^ temp[c];
        }
    }
    let mut round_keys = Vec::with_capacity(nr + 1);
    for r in 0..=nr {
        let mut rk = [0u8; 16];
        for c in 0..4 {
            rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]);
        }
        round_keys.push(rk);
    }
    Ok((nr, round_keys))
}

fn aes_encrypt_block(nr: usize, rk: &[[u8; 16]], block: &[u8; 16]) -> [u8; 16] {
    let mut s = *block;
    for i in 0..16 {
        s[i] ^= rk[0][i];
    }
    for round in 1..=nr {
        for b in &mut s {
            *b = AES_SBOX[*b as usize];
        }
        // ShiftRows (column-major state[col*4 + row])
        let t1 = s[1];
        s[1] = s[5];
        s[5] = s[9];
        s[9] = s[13];
        s[13] = t1;
        let t2 = s[2];
        let t6 = s[6];
        s[2] = s[10];
        s[6] = s[14];
        s[10] = t2;
        s[14] = t6;
        let t15 = s[15];
        s[15] = s[11];
        s[11] = s[7];
        s[7] = s[3];
        s[3] = t15;

        if round < nr {
            for col in 0..4 {
                let i = col * 4;
                let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
                let t = a0 ^ a1 ^ a2 ^ a3;
                s[i] ^= t ^ xtime(a0 ^ a1);
                s[i + 1] ^= t ^ xtime(a1 ^ a2);
                s[i + 2] ^= t ^ xtime(a2 ^ a3);
                s[i + 3] ^= t ^ xtime(a3 ^ a0);
            }
        }
        for i in 0..16 {
            s[i] ^= rk[round][i];
        }
    }
    s
}

fn aes_decrypt_block(nr: usize, rk: &[[u8; 16]], block: &[u8; 16]) -> [u8; 16] {
    let mut s = *block;
    for i in 0..16 {
        s[i] ^= rk[nr][i];
    }
    for round in (0..nr).rev() {
        // InvShiftRows
        let t13 = s[13];
        s[13] = s[9];
        s[9] = s[5];
        s[5] = s[1];
        s[1] = t13;
        let t2 = s[2];
        let t6 = s[6];
        s[2] = s[10];
        s[6] = s[14];
        s[10] = t2;
        s[14] = t6;
        let t3 = s[3];
        s[3] = s[7];
        s[7] = s[11];
        s[11] = s[15];
        s[15] = t3;

        for b in &mut s {
            *b = AES_INV_SBOX[*b as usize];
        }
        for i in 0..16 {
            s[i] ^= rk[round][i];
        }
        if round > 0 {
            for col in 0..4 {
                let i = col * 4;
                let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
                s[i] = gf_mul(0x0e, a0) ^ gf_mul(0x0b, a1) ^ gf_mul(0x0d, a2) ^ gf_mul(0x09, a3);
                s[i + 1] =
                    gf_mul(0x09, a0) ^ gf_mul(0x0e, a1) ^ gf_mul(0x0b, a2) ^ gf_mul(0x0d, a3);
                s[i + 2] =
                    gf_mul(0x0d, a0) ^ gf_mul(0x09, a1) ^ gf_mul(0x0e, a2) ^ gf_mul(0x0b, a3);
                s[i + 3] =
                    gf_mul(0x0b, a0) ^ gf_mul(0x0d, a1) ^ gf_mul(0x09, a2) ^ gf_mul(0x0e, a3);
            }
        }
    }
    s
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AesScriptOpts {
    mode: String,
    iv: String,
    aad: String,
    key_encoding: String,
    iv_encoding: String,
    input_encoding: String,
    output_encoding: String,
}

fn parse_aes_opts(opts_json: &str) -> AesScriptOpts {
    let trimmed = opts_json.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "undefined" {
        return AesScriptOpts::default();
    }
    if let Ok(opts) = serde_json::from_str::<AesScriptOpts>(trimmed) {
        opts
    } else {
        AesScriptOpts {
            iv: trimmed.to_owned(),
            ..Default::default()
        }
    }
}

fn aes_encrypt_impl(plain: &str, key_str: &str, opts_json: &str) -> Result<String, String> {
    let opts = parse_aes_opts(opts_json);
    let key_bytes = decode_encoded_bytes(key_str, &opts.key_encoding)?;
    let plain_bytes = decode_encoded_bytes(plain, &opts.input_encoding)?;
    let iv_bytes = if opts.iv.is_empty() {
        Vec::new()
    } else {
        decode_encoded_bytes(&opts.iv, &opts.iv_encoding)?
    };
    let mode = if opts.mode.trim().is_empty() {
        "cbc".to_owned()
    } else {
        opts.mode.trim().to_ascii_lowercase()
    };

    let cipher = match mode.as_str() {
        "cbc" | "aes-cbc" | "aes-128-cbc" | "aes-256-cbc" => {
            let mut iv = [0u8; 16];
            if !iv_bytes.is_empty() {
                if iv_bytes.len() != 16 {
                    return Err(format!("AES-CBC IV 必须为 16 字节，当前 {} 字节", iv_bytes.len()));
                }
                iv.copy_from_slice(&iv_bytes);
            }
            let (nr, rk) = aes_key_expansion(&key_bytes)?;
            let pad_len = 16 - (plain_bytes.len() % 16);
            let mut padded = Vec::with_capacity(plain_bytes.len() + pad_len);
            padded.extend_from_slice(&plain_bytes);
            padded.resize(plain_bytes.len() + pad_len, pad_len as u8);

            let mut out = Vec::with_capacity(padded.len());
            let mut prev = iv;
            for chunk in padded.chunks_exact(16) {
                let mut blk = [0u8; 16];
                for i in 0..16 {
                    blk[i] = chunk[i] ^ prev[i];
                }
                let enc = aes_encrypt_block(nr, &rk, &blk);
                out.extend_from_slice(&enc);
                prev = enc;
            }
            out
        }
        "gcm" | "aes-gcm" | "aes-128-gcm" | "aes-256-gcm" => {
            let alg = match key_bytes.len() {
                16 => &AES_128_GCM,
                32 => &AES_256_GCM,
                len => {
                    return Err(format!(
                        "AES-GCM 密钥必须为 16 (AES-128) 或 32 (AES-256) 字节，当前 {len} 字节"
                    ));
                }
            };
            if iv_bytes.len() != 12 {
                return Err(format!(
                    "AES-GCM Nonce/IV 必须为 12 字节，当前 {} 字节",
                    iv_bytes.len()
                ));
            }
            let unbound = UnboundKey::new(alg, &key_bytes)
                .map_err(|_| "AES-GCM 密钥初始化失败".to_owned())?;
            let key = LessSafeKey::new(unbound);
            let nonce = Nonce::try_assume_unique_for_key(&iv_bytes)
                .map_err(|_| "AES-GCM Nonce 初始化失败".to_owned())?;
            let mut in_out = plain_bytes;
            key.seal_in_place_append_tag(nonce, Aad::from(opts.aad.as_bytes()), &mut in_out)
                .map_err(|_| "AES-GCM 加密失败".to_owned())?;
            in_out
        }
        other => return Err(format!("不支持的 AES 模式 `{other}`（支持 cbc / gcm）")),
    };

    let out_enc = if opts.output_encoding.trim().is_empty() {
        "base64"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&cipher, out_enc)
}

fn aes_decrypt_impl(cipher_str: &str, key_str: &str, opts_json: &str) -> Result<String, String> {
    let opts = parse_aes_opts(opts_json);
    let key_bytes = decode_encoded_bytes(key_str, &opts.key_encoding)?;
    let in_enc = if opts.input_encoding.trim().is_empty() {
        "base64"
    } else {
        opts.input_encoding.trim()
    };
    let cipher_bytes = decode_encoded_bytes(cipher_str, in_enc)?;
    let iv_bytes = if opts.iv.is_empty() {
        Vec::new()
    } else {
        decode_encoded_bytes(&opts.iv, &opts.iv_encoding)?
    };
    let mode = if opts.mode.trim().is_empty() {
        "cbc".to_owned()
    } else {
        opts.mode.trim().to_ascii_lowercase()
    };

    let plain = match mode.as_str() {
        "cbc" | "aes-cbc" | "aes-128-cbc" | "aes-256-cbc" => {
            if cipher_bytes.is_empty() || cipher_bytes.len() % 16 != 0 {
                return Err("AES-CBC 密文长度必须为 16 字节的整数倍".to_owned());
            }
            let mut iv = [0u8; 16];
            if !iv_bytes.is_empty() {
                if iv_bytes.len() != 16 {
                    return Err(format!("AES-CBC IV 必须为 16 字节，当前 {} 字节", iv_bytes.len()));
                }
                iv.copy_from_slice(&iv_bytes);
            }
            let (nr, rk) = aes_key_expansion(&key_bytes)?;
            let mut out = Vec::with_capacity(cipher_bytes.len());
            let mut prev = iv;
            for chunk in cipher_bytes.chunks_exact(16) {
                let mut blk = [0u8; 16];
                blk.copy_from_slice(chunk);
                let dec = aes_decrypt_block(nr, &rk, &blk);
                for i in 0..16 {
                    out.push(dec[i] ^ prev[i]);
                }
                prev = blk;
            }
            let pad = *out.last().unwrap_or(&0) as usize;
            if pad == 0 || pad > 16 || pad > out.len() || !out[out.len() - pad..].iter().all(|&b| b as usize == pad) {
                return Err("AES-CBC PKCS#7 填充校验失败（密钥或 IV 可能不正确）".to_owned());
            }
            out.truncate(out.len() - pad);
            out
        }
        "gcm" | "aes-gcm" | "aes-128-gcm" | "aes-256-gcm" => {
            let alg = match key_bytes.len() {
                16 => &AES_128_GCM,
                32 => &AES_256_GCM,
                len => {
                    return Err(format!(
                        "AES-GCM 密钥必须为 16 (AES-128) 或 32 (AES-256) 字节，当前 {len} 字节"
                    ));
                }
            };
            if iv_bytes.len() != 12 {
                return Err(format!(
                    "AES-GCM Nonce/IV 必须为 12 字节，当前 {} 字节",
                    iv_bytes.len()
                ));
            }
            let unbound = UnboundKey::new(alg, &key_bytes)
                .map_err(|_| "AES-GCM 密钥初始化失败".to_owned())?;
            let key = LessSafeKey::new(unbound);
            let nonce = Nonce::try_assume_unique_for_key(&iv_bytes)
                .map_err(|_| "AES-GCM Nonce 初始化失败".to_owned())?;
            let mut in_out = cipher_bytes;
            let decrypted = key
                .open_in_place(nonce, Aad::from(opts.aad.as_bytes()), &mut in_out)
                .map_err(|_| "AES-GCM 认证解密失败（密钥、IV 或密文可能被篡改）".to_owned())?;
            decrypted.to_vec()
        }
        other => return Err(format!("不支持的 AES 模式 `{other}`（支持 cbc / gcm）")),
    };

    let out_enc = if opts.output_encoding.trim().is_empty() {
        "utf8"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&plain, out_enc)
}

// ---- RSA-SHA256 Signing & Verification via `ring` + `rustls-pemfile` ----

fn load_rsa_key_pair(pem: &str) -> Result<RsaKeyPair, String> {
    let mut reader = std::io::BufReader::new(pem.as_bytes());
    let key = rustls_pemfile::private_key(&mut reader)
        .map_err(|e| format!("解析 RSA 私钥 PEM 失败: {e}"))?
        .ok_or_else(|| "PEM 中未找到有效的私钥块".to_owned())?;
    match key {
        rustls::pki_types::PrivateKeyDer::Pkcs8(der) => RsaKeyPair::from_pkcs8(der.secret_pkcs8_der())
            .or_else(|_| RsaKeyPair::from_der(der.secret_pkcs8_der()))
            .map_err(|_| "加载 PKCS#8 RSA 私钥失败".to_owned()),
        rustls::pki_types::PrivateKeyDer::Pkcs1(der) => {
            RsaKeyPair::from_der(der.secret_pkcs1_der())
                .map_err(|_| "加载 PKCS#1 RSA 私钥失败".to_owned())
        }
        _ => Err("仅支持 PKCS#1 / PKCS#8 格式的 RSA 私钥".to_owned()),
    }
}

fn read_asn1_tlv_len(bytes: &[u8], idx: &mut usize) -> Option<usize> {
    let b = *bytes.get(*idx)?;
    *idx += 1;
    if (b & 0x80) == 0 {
        return Some(b as usize);
    }
    let count = (b & 0x7f) as usize;
    if count == 0 || count > 4 || *idx + count > bytes.len() {
        return None;
    }
    let mut len = 0usize;
    for _ in 0..count {
        len = (len << 8) | (*bytes.get(*idx)? as usize);
        *idx += 1;
    }
    Some(len)
}

fn extract_pkcs1_from_spki(spki_der: &[u8]) -> Option<&[u8]> {
    // SubjectPublicKeyInfo ::= SEQUENCE { algorithm AlgorithmIdentifier, subjectPublicKey BIT STRING }
    let mut idx = 0usize;
    if *spki_der.get(idx)? != 0x30 {
        return None;
    }
    idx += 1;
    let _seq_len = read_asn1_tlv_len(spki_der, &mut idx)?;
    if *spki_der.get(idx)? != 0x30 {
        return None;
    }
    idx += 1;
    let alg_len = read_asn1_tlv_len(spki_der, &mut idx)?;
    idx = idx.checked_add(alg_len)?;
    if *spki_der.get(idx)? != 0x03 {
        return None;
    }
    idx += 1;
    let bit_len = read_asn1_tlv_len(spki_der, &mut idx)?;
    if bit_len < 2 || idx + bit_len > spki_der.len() || spki_der[idx] != 0x00 {
        return None;
    }
    Some(&spki_der[idx + 1..idx + bit_len])
}

fn load_rsa_public_der(pem_or_b64: &str) -> Result<Vec<u8>, String> {
    let trimmed = pem_or_b64.trim();
    if trimmed.contains("-----BEGIN") {
        let mut reader = std::io::BufReader::new(trimmed.as_bytes());
        while let Some(item) = rustls_pemfile::read_one(&mut reader)
            .map_err(|e| format!("解析 RSA 公钥 PEM 失败: {e}"))?
        {
            match item {
                rustls_pemfile::Item::SubjectPublicKeyInfo(spki) => {
                    let der = spki.as_ref();
                    if let Some(pkcs1) = extract_pkcs1_from_spki(der) {
                        return Ok(pkcs1.to_vec());
                    }
                    return Ok(der.to_vec());
                }
                rustls_pemfile::Item::Pkcs1Key(pkcs1) => {
                    return Ok(pkcs1.secret_pkcs1_der().to_vec());
                }
                _ => continue,
            }
        }
        Err("PEM 中未找到 RSA 公钥块".to_owned())
    } else {
        let der = B64_STD
            .decode(trimmed)
            .map_err(|e| format!("RSA 公钥 Base64 解析失败: {e}"))?;
        Ok(extract_pkcs1_from_spki(&der)
            .map(|s| s.to_vec())
            .unwrap_or(der))
    }
}

fn rsa_sign_sha256_impl(private_pem: &str, msg: &str, output_encoding: &str) -> Result<String, String> {
    let key_pair = load_rsa_key_pair(private_pem)?;
    let rng = SystemRandom::new();
    let mut sig = vec![0u8; key_pair.public().modulus_len()];
    key_pair
        .sign(&RSA_PKCS1_SHA256, &rng, msg.as_bytes(), &mut sig)
        .map_err(|_| "RSA-SHA256 签名失败".to_owned())?;
    let out_enc = if output_encoding.trim().is_empty() {
        "base64"
    } else {
        output_encoding.trim()
    };
    encode_bytes_with(&sig, out_enc)
}

fn rsa_verify_sha256_impl(
    public_pem: &str,
    msg: &str,
    sig_str: &str,
    input_encoding: &str,
) -> Result<bool, String> {
    let pub_der = load_rsa_public_der(public_pem)?;
    let in_enc = if input_encoding.trim().is_empty() {
        "base64"
    } else {
        input_encoding.trim()
    };
    let sig_bytes = decode_encoded_bytes(sig_str, in_enc)?;
    let pk = UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, pub_der);
    Ok(pk.verify(msg.as_bytes(), &sig_bytes).is_ok())
}

// ---- JWT Decode / Sign / Verify ----

fn jwt_decode_json(token: &str) -> Result<String, String> {
    let parts: Vec<&str> = token.trim().split('.').collect();
    if parts.len() != 3 {
        return Err("JWT 必须由 3 段（header.payload.signature）组成".to_owned());
    }
    let h_bytes = B64_URL
        .decode(parts[0].trim_end_matches('='))
        .map_err(|e| format!("JWT Header 解码失败: {e}"))?;
    let p_bytes = B64_URL
        .decode(parts[1].trim_end_matches('='))
        .map_err(|e| format!("JWT Payload 解码失败: {e}"))?;
    let header: serde_json::Value =
        serde_json::from_slice(&h_bytes).map_err(|e| format!("JWT Header JSON 无效: {e}"))?;
    let payload: serde_json::Value =
        serde_json::from_slice(&p_bytes).map_err(|e| format!("JWT Payload JSON 无效: {e}"))?;
    Ok(serde_json::json!({
        "header": header,
        "payload": payload,
        "signature": parts[2]
    })
    .to_string())
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct JwtSignOpts {
    alg: String,
    expires_in_sec: Option<u64>,
    header: Option<serde_json::Value>,
}

fn jwt_sign_impl(payload_json: &str, secret_or_pem: &str, opts_json: &str) -> Result<String, String> {
    let mut payload: serde_json::Value =
        serde_json::from_str(payload_json).map_err(|e| format!("JWT payload 无效: {e}"))?;
    let trimmed_opts = opts_json.trim();
    let opts: JwtSignOpts = if trimmed_opts.is_empty() || trimmed_opts == "null" || trimmed_opts == "undefined" {
        JwtSignOpts::default()
    } else if let Ok(v) = serde_json::from_str::<JwtSignOpts>(trimmed_opts) {
        v
    } else {
        JwtSignOpts {
            alg: trimmed_opts.to_owned(),
            ..Default::default()
        }
    };
    let alg = if opts.alg.trim().is_empty() {
        "HS256".to_owned()
    } else {
        opts.alg.trim().to_ascii_uppercase()
    };

    if let Some(exp_sec) = opts.expires_in_sec {
        if let Some(obj) = payload.as_object_mut() {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            obj.entry("iat".to_owned())
                .or_insert_with(|| serde_json::json!(now));
            obj.entry("exp".to_owned())
                .or_insert_with(|| serde_json::json!(now + exp_sec));
        }
    }

    let mut header_val = serde_json::json!({ "alg": alg, "typ": "JWT" });
    if let (Some(base), Some(serde_json::Value::Object(extra))) = (header_val.as_object_mut(), opts.header) {
        for (k, v) in extra {
            base.insert(k, v);
        }
    }
    let h_b64 = B64_URL.encode(header_val.to_string().as_bytes());
    let p_b64 = B64_URL.encode(payload.to_string().as_bytes());
    let signing_input = format!("{h_b64}.{p_b64}");

    let sig_bytes = match alg.as_str() {
        "HS256" => ring_hmac_bytes(hmac::HMAC_SHA256, secret_or_pem.as_bytes(), signing_input.as_bytes()),
        "HS384" => ring_hmac_bytes(hmac::HMAC_SHA384, secret_or_pem.as_bytes(), signing_input.as_bytes()),
        "HS512" => ring_hmac_bytes(hmac::HMAC_SHA512, secret_or_pem.as_bytes(), signing_input.as_bytes()),
        "RS256" => {
            let key_pair = load_rsa_key_pair(secret_or_pem)?;
            let rng = SystemRandom::new();
            let mut sig = vec![0u8; key_pair.public().modulus_len()];
            key_pair
                .sign(&RSA_PKCS1_SHA256, &rng, signing_input.as_bytes(), &mut sig)
                .map_err(|_| "JWT RS256 签名失败".to_owned())?;
            sig
        }
        other => return Err(format!("不支持的 JWT 算法 `{other}`（支持 HS256 / HS384 / HS512 / RS256）")),
    };
    let s_b64 = B64_URL.encode(sig_bytes);
    Ok(format!("{signing_input}.{s_b64}"))
}

fn jwt_verify_json(token: &str, secret_or_pem: &str) -> String {
    let parts: Vec<&str> = token.trim().split('.').collect();
    if parts.len() != 3 {
        return serde_json::json!({
            "valid": false,
            "expired": false,
            "header": null,
            "payload": null,
            "error": "JWT 格式无效"
        })
        .to_string();
    }
    let decoded: serde_json::Value = match jwt_decode_json(token).and_then(|s| {
        serde_json::from_str(&s).map_err(|e| format!("JWT 解析失败: {e}"))
    }) {
        Ok(v) => v,
        Err(e) => {
            return serde_json::json!({
                "valid": false,
                "expired": false,
                "header": null,
                "payload": null,
                "error": e
            })
            .to_string();
        }
    };
    let header = decoded["header"].clone();
    let payload = decoded["payload"].clone();
    let alg = header["alg"].as_str().unwrap_or("HS256").to_ascii_uppercase();
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let Ok(sig_bytes) = B64_URL.decode(parts[2].trim_end_matches('=')) else {
        return serde_json::json!({
            "valid": false,
            "expired": false,
            "header": header,
            "payload": payload,
            "error": "JWT 签名 Base64URL 解码失败"
        })
        .to_string();
    };

    let sig_ok = match alg.as_str() {
        "HS256" => {
            let key = hmac::Key::new(hmac::HMAC_SHA256, secret_or_pem.as_bytes());
            hmac::verify(&key, signing_input.as_bytes(), &sig_bytes).is_ok()
        }
        "HS384" => {
            let key = hmac::Key::new(hmac::HMAC_SHA384, secret_or_pem.as_bytes());
            hmac::verify(&key, signing_input.as_bytes(), &sig_bytes).is_ok()
        }
        "HS512" => {
            let key = hmac::Key::new(hmac::HMAC_SHA512, secret_or_pem.as_bytes());
            hmac::verify(&key, signing_input.as_bytes(), &sig_bytes).is_ok()
        }
        "RS256" => load_rsa_public_der(secret_or_pem)
            .map(|der| {
                UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, der)
                    .verify(signing_input.as_bytes(), &sig_bytes)
                    .is_ok()
            })
            .unwrap_or(false),
        _ => false,
    };

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let expired = payload["exp"].as_u64().map(|exp| now >= exp).unwrap_or(false);
    let valid = sig_ok && !expired;
    let error = if !sig_ok {
        Some("JWT 签名校验不通过".to_owned())
    } else if expired {
        Some("JWT 已过期 (exp)".to_owned())
    } else {
        None
    };

    serde_json::json!({
        "valid": valid,
        "expired": expired,
        "header": header,
        "payload": payload,
        "error": error
    })
    .to_string()
}

// ============================================================================
// UUID, PRNG & Rich Dynamic Mock Generators (`{{$...}}`, `{{fn(...)}}`, `ctx.mock`)
// ============================================================================

fn next_rand_u64() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = RAND_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut z = (nanos as u64)
        ^ ((nanos >> 64) as u64).rotate_left(17)
        ^ (std::process::id() as u64).wrapping_shl(32)
        ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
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

fn format_utc_datetime(secs: u64, millis: u32, date_only: bool) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    if date_only {
        format!("{year:04}-{m:02}-{d:02}")
    } else {
        format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
    }
}

fn rand_alnum_string(len: usize) -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let n = len.clamp(1, 256);
    let mut out = String::with_capacity(n);
    for _ in 0..n {
        let idx = (next_rand_u64() as usize) % CHARS.len();
        out.push(CHARS[idx] as char);
    }
    out
}

fn rand_hex_string(byte_len: usize) -> String {
    let n = byte_len.clamp(1, 128);
    let mut bytes = Vec::with_capacity(n);
    for _ in 0..n {
        bytes.push((next_rand_u64() & 0xff) as u8);
    }
    hex_lower(&bytes)
}

fn rand_range_i64(min: i64, max: i64) -> i64 {
    let (lo, hi) = if min <= max { (min, max) } else { (max, min) };
    let span = (hi as i128 - lo as i128 + 1).max(1) as u128;
    let offset = ((next_rand_u64() as u128) % span) as i128;
    (lo as i128 + offset) as i64
}

fn mock_generate(kind: &str, arg1: Option<i64>, arg2: Option<i64>) -> Option<String> {
    let dur = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    match kind {
        "$timestamp" | "timestamp" | "now" => Some(dur.as_secs().to_string()),
        "$timestampMs" | "timestampMs" | "nowMs" => Some(dur.as_millis().to_string()),
        "$isoTimestamp" | "isoTimestamp" => {
            Some(format_utc_datetime(dur.as_secs(), dur.subsec_millis(), false))
        }
        "$date" | "date" => Some(format_utc_datetime(dur.as_secs(), dur.subsec_millis(), true)),
        "$uuid" | "$guid" | "uuid" | "guid" => Some(generate_uuid_v4()),
        "$randomInt" | "randomInt" => {
            let (lo, hi) = match (arg1, arg2) {
                (Some(a), Some(b)) => (a, b),
                (Some(hi), None) => (0, hi.max(0)),
                _ => (0, 999),
            };
            Some(rand_range_i64(lo, hi).to_string())
        }
        "$randomString" | "randomString" => {
            let len = arg1.unwrap_or(12).clamp(1, 256) as usize;
            Some(rand_alnum_string(len))
        }
        "$randomHex" | "randomHex" => {
            let len = arg1.unwrap_or(16).clamp(1, 128) as usize;
            Some(rand_hex_string(len))
        }
        "$randomBoolean" | "boolean" => {
            Some(if (next_rand_u64() & 1) == 0 { "true" } else { "false" }.to_owned())
        }
        "$randomEmail" | "email" => {
            const DOMAINS: &[&str] = &["example.com", "miowire.dev", "test.org", "mail.net"];
            let user = rand_alnum_string(7).to_ascii_lowercase();
            let dom = DOMAINS[(next_rand_u64() as usize) % DOMAINS.len()];
            Some(format!("{user}@{dom}"))
        }
        "$randomUserName" | "username" => {
            const PREFIX: &[&str] = &["mio", "alex", "kai", "lin", "nova", "zoe", "ray", "echo"];
            let p = PREFIX[(next_rand_u64() as usize) % PREFIX.len()];
            Some(format!("{p}_{}", rand_range_i64(100, 9999)))
        }
        "$randomFullName" | "name" => {
            const FIRST: &[&str] = &["Alice", "Bob", "Carol", "David", "Elena", "Frank", "Grace", "Leo"];
            const LAST: &[&str] = &["Chen", "Lin", "Wang", "Smith", "Miller", "Taylor", "Zhang", "Wu"];
            let f = FIRST[(next_rand_u64() as usize) % FIRST.len()];
            let l = LAST[(next_rand_u64() as usize) % LAST.len()];
            Some(format!("{f} {l}"))
        }
        "$cnName" | "cnName" => {
            const SUR: &[&str] = &["张", "李", "王", "陈", "林", "刘", "周", "黄", "赵", "吴"];
            const GIVEN: &[&str] = &["子涵", "思远", "若曦", "浩然", "语桐", "嘉诚", "雨晴", "铭泽", "诗琪", "宇航"];
            let s = SUR[(next_rand_u64() as usize) % SUR.len()];
            let g = GIVEN[(next_rand_u64() as usize) % GIVEN.len()];
            Some(format!("{s}{g}"))
        }
        "$cnPhone" | "$randomPhoneNumber" | "cnPhone" => {
            const HEADS: &[&str] = &["138", "139", "158", "186", "188", "177", "199"];
            let h = HEADS[(next_rand_u64() as usize) % HEADS.len()];
            let tail = rand_range_i64(10_000_000, 99_999_999);
            Some(format!("{h}{tail}"))
        }
        "$randomIP" | "ip" => {
            let a = rand_range_i64(11, 223);
            let b = rand_range_i64(1, 254);
            let c = rand_range_i64(1, 254);
            let d = rand_range_i64(2, 254);
            Some(format!("{a}.{b}.{c}.{d}"))
        }
        "$randomUrl" | "url" => {
            let slug = rand_alnum_string(6).to_ascii_lowercase();
            Some(format!("https://api.example.com/v1/{slug}"))
        }
        "$randomColor" | "color" => {
            let rgb = (next_rand_u64() & 0xff_ffff) as u32;
            Some(format!("#{rgb:06x}"))
        }
        _ => None,
    }
}

/// Resolves both Postman-style `{{$uuid}}` and CyberAPI-style `{{randomInt(1, 100)}}` expressions.
pub fn resolve_dynamic_template_expr(raw_key: &str) -> Option<String> {
    let trimmed = raw_key.trim();
    if let Some(open) = trimmed.find('(') {
        if let Some(close) = trimmed.rfind(')') {
            if close > open && trimmed[close + 1..].trim().is_empty() {
                let fn_name = trimmed[..open].trim();
                let args_str = trimmed[open + 1..close].trim();
                let mut parsed_args: Vec<Option<i64>> = Vec::new();
                if !args_str.is_empty() {
                    for seg in args_str.split(',') {
                        parsed_args.push(seg.trim().parse::<i64>().ok());
                    }
                }
                let a1 = parsed_args.first().copied().flatten();
                let a2 = parsed_args.get(1).copied().flatten();
                return mock_generate(fn_name, a1, a2);
            }
        }
    }
    mock_generate(trimmed, None, None)
}

// ============================================================================
// Shared QuickJS Sandbox Prelude (Async + Crypto + Mock + Cookies + Fetch)
// ============================================================================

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
    if (v instanceof Error) return v.message || String(v);
    try {
      return JSON.stringify(v, null, 2);
    } catch (_e) {
      return String(v);
    }
  }

  function pushLog(level, args) {
    if (logs.length >= 250 || totalLogBytes >= 65536) return;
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

  function strOf(v) { return String(v == null ? "" : v); }
  function optJson(o) {
    if (o == null) return "";
    if (typeof o === "string") return o;
    return JSON.stringify(o);
  }
  function unwrapHostResult(raw) {
    var parsed = JSON.parse(raw);
    if (!parsed.ok) throw new Error(parsed.error || "脚本内置加密/网络函数执行失败");
    return parsed.data;
  }

  var cryptoApi = {
    sha256: function (s) { return __mw_sha256(strOf(s)); },
    sha256Base64: function (s) { return __mw_sha256_b64(strOf(s)); },
    sha512: function (s) { return __mw_sha512(strOf(s)); },
    sha512Base64: function (s) { return __mw_sha512_b64(strOf(s)); },
    sha1: function (s) { return __mw_sha1(strOf(s)); },
    sha1Base64: function (s) { return __mw_sha1_b64(strOf(s)); },
    md5: function (s) { return __mw_md5(strOf(s)); },
    md5Base64: function (s) { return __mw_md5_b64(strOf(s)); },
    hmacMd5: function (secret, msg) { return __mw_hmac_md5(strOf(secret), strOf(msg)); },
    hmacMd5Base64: function (secret, msg) { return __mw_hmac_md5_b64(strOf(secret), strOf(msg)); },
    hmacSha1: function (secret, msg) { return __mw_hmac_sha1(strOf(secret), strOf(msg)); },
    hmacSha1Base64: function (secret, msg) { return __mw_hmac_sha1_b64(strOf(secret), strOf(msg)); },
    hmacSha256: function (secret, msg) { return __mw_hmac_sha256(strOf(secret), strOf(msg)); },
    hmacSha256Base64: function (secret, msg) { return __mw_hmac_sha256_b64(strOf(secret), strOf(msg)); },
    hmacSha384: function (secret, msg) { return __mw_hmac_sha384(strOf(secret), strOf(msg)); },
    hmacSha384Base64: function (secret, msg) { return __mw_hmac_sha384_b64(strOf(secret), strOf(msg)); },
    hmacSha512: function (secret, msg) { return __mw_hmac_sha512(strOf(secret), strOf(msg)); },
    hmacSha512Base64: function (secret, msg) { return __mw_hmac_sha512_b64(strOf(secret), strOf(msg)); },
    aesEncrypt: function (plain, key, opts) { return unwrapHostResult(__mw_aes_enc(strOf(plain), strOf(key), optJson(opts))); },
    aesDecrypt: function (cipher, key, opts) { return unwrapHostResult(__mw_aes_dec(strOf(cipher), strOf(key), optJson(opts))); },
    rsaSignSha256: function (privPem, msg, enc) { return unwrapHostResult(__mw_rsa_sign(strOf(privPem), strOf(msg), strOf(enc))); },
    rsaVerifySha256: function (pubPem, msg, sig, enc) { return unwrapHostResult(__mw_rsa_verify(strOf(pubPem), strOf(msg), strOf(sig), strOf(enc))); },
    jwtDecode: function (tok) { return unwrapHostResult(__mw_jwt_decode(strOf(tok))); },
    jwtSign: function (payload, secretOrPem, opts) {
      var pJson = typeof payload === "string" ? payload : JSON.stringify(payload || {});
      return unwrapHostResult(__mw_jwt_sign(pJson, strOf(secretOrPem), optJson(opts)));
    },
    jwtVerify: function (tok, secretOrPem) { return JSON.parse(__mw_jwt_verify(strOf(tok), strOf(secretOrPem))); },
    base64Encode: function (s) { return __mw_b64_enc(strOf(s)); },
    base64Decode: function (s) { return __mw_b64_dec(strOf(s)); },
    base64UrlEncode: function (s) { return __mw_b64url_enc(strOf(s)); },
    base64UrlDecode: function (s) { return __mw_b64url_dec(strOf(s)); },
    hexEncode: function (s) { return __mw_hex_enc(strOf(s)); },
    hexDecode: function (s) { return unwrapHostResult(__mw_hex_dec(strOf(s))); },
    urlEncode: function (s) { return __mw_url_enc(strOf(s)); },
    urlDecode: function (s) { return __mw_url_dec(strOf(s)); },
    randomBytes: function (n) { return __mw_rand_bytes(n == null ? 16 : Number(n)); },
    uuid: function () { return __mw_uuid(); },
  };

  var mockApi = {
    uuid: function () { return __mw_mock("uuid", 0, 0); },
    timestamp: function () { return Number(__mw_mock("timestamp", 0, 0)); },
    timestampMs: function () { return Number(__mw_mock("timestampMs", 0, 0)); },
    isoTimestamp: function () { return __mw_mock("isoTimestamp", 0, 0); },
    date: function () { return __mw_mock("date", 0, 0); },
    randomInt: function (min, max) {
      if (arguments.length === 0) return Number(__mw_mock("randomInt", 0, 999));
      if (arguments.length === 1) return Number(__mw_mock("randomInt", 0, Number(min)));
      return Number(__mw_mock("randomInt", Number(min), Number(max)));
    },
    randomString: function (len) { return __mw_mock("randomString", len == null ? 12 : Number(len), 0); },
    randomHex: function (len) { return __mw_mock("randomHex", len == null ? 16 : Number(len), 0); },
    boolean: function () { return __mw_mock("boolean", 0, 0) === "true"; },
    email: function () { return __mw_mock("email", 0, 0); },
    username: function () { return __mw_mock("username", 0, 0); },
    name: function () { return __mw_mock("name", 0, 0); },
    cnName: function () { return __mw_mock("cnName", 0, 0); },
    cnPhone: function () { return __mw_mock("cnPhone", 0, 0); },
    ip: function () { return __mw_mock("ip", 0, 0); },
    url: function () { return __mw_mock("url", 0, 0); },
    color: function () { return __mw_mock("color", 0, 0); },
    pick: function (arr) {
      if (!Array.isArray(arr) || arr.length === 0) return undefined;
      var idx = Number(__mw_mock("randomInt", 0, arr.length - 1));
      return arr[idx];
    },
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
      __replaceList: function (nextList) {
        if (!mutable) return;
        items = [];
        for (var i = 0; i < (nextList || []).length; i++) {
          items.push({ name: String(nextList[i].name || ""), value: String(nextList[i].value || "") });
        }
      },
    };
  }

  function safeDec(s) {
    if (s.indexOf("{{") >= 0) return s;
    return __mw_url_dec(s);
  }
  function safeEnc(s) {
    var str = String(s == null ? "" : s);
    return str.replace(/(\{\{[^}]*\}\})/g, "\u0000$1\u0000").split("\u0000").map(function (seg) {
      if (seg.slice(0, 2) === "{{" && seg.slice(-2) === "}}") return seg;
      return __mw_url_enc(seg);
    }).join("");
  }

  function parseQuery(urlStr, opts) {
    var rawMode = opts && opts.raw;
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
      var k = eq < 0 ? pairs[i] : pairs[i].slice(0, eq);
      var v = eq < 0 ? "" : pairs[i].slice(eq + 1);
      out.push({
        name: rawMode ? k : safeDec(k),
        value: rawMode ? v : safeDec(v),
      });
    }
    return out;
  }

  function writeQuery(urlStr, rows, opts) {
    var rawMode = opts && opts.raw;
    var qIdx = urlStr.indexOf("?");
    var hIdx = urlStr.indexOf("#");
    var baseEnd = qIdx >= 0 ? qIdx : (hIdx >= 0 ? hIdx : urlStr.length);
    var base = urlStr.slice(0, baseEnd);
    var frag = hIdx >= 0 ? urlStr.slice(hIdx) : "";
    if (!rows.length) return base + frag;
    var parts = [];
    for (var i = 0; i < rows.length; i++) {
      var k = rawMode ? rows[i].name : safeEnc(rows[i].name);
      var v = rawMode ? rows[i].value : safeEnc(rows[i].value);
      parts.push(k + "=" + v);
    }
    return base + "?" + parts.join("&") + frag;
  }

  function parseCookieHeader(headerStr) {
    var map = {};
    if (!headerStr) return map;
    var parts = String(headerStr).split(";");
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i].trim();
      if (!seg) continue;
      var eq = seg.indexOf("=");
      if (eq <= 0) continue;
      map[seg.slice(0, eq).trim()] = seg.slice(eq + 1).trim();
    }
    return map;
  }

  function serializeCookieHeader(map) {
    var pairs = [];
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      pairs.push(keys[i] + "=" + map[keys[i]]);
    }
    return pairs.join("; ");
  }

  var reqMutable = init.phase === "pre" || init.phase === "capture_request";
  var reqHeaders = makeHeaders(init.request.headers, reqMutable);
  var reqObj = {
    method: String(init.request.method || "GET"),
    url: String(init.request.url || ""),
    body: String(init.request.body || ""),
    headers: reqHeaders,
    json: function () {
      return reqObj.body ? JSON.parse(reqObj.body) : null;
    },
    setJson: function (obj) {
      if (!reqMutable) return;
      reqObj.body = typeof obj === "string" ? obj : JSON.stringify(obj);
      if (!reqHeaders.has("content-type")) {
        reqHeaders.set("Content-Type", "application/json");
      }
    },
    query: {
      get: function (k, opts) {
        var rows = parseQuery(reqObj.url, opts);
        for (var i = 0; i < rows.length; i++) if (rows[i].name === String(k)) return rows[i].value;
        return undefined;
      },
      set: function (k, v, opts) {
        if (!reqMutable) return;
        var rows = parseQuery(reqObj.url, opts);
        var found = false;
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].name === String(k)) {
            rows[i].value = String(v);
            found = true;
            break;
          }
        }
        if (!found) rows.push({ name: String(k), value: String(v) });
        reqObj.url = writeQuery(reqObj.url, rows, opts);
      },
      remove: function (k, opts) {
        if (!reqMutable) return;
        var rows = parseQuery(reqObj.url, opts).filter(function (r) { return r.name !== String(k); });
        reqObj.url = writeQuery(reqObj.url, rows, opts);
      },
      toObject: function (opts) {
        var out = {};
        var rows = parseQuery(reqObj.url, opts);
        for (var i = 0; i < rows.length; i++) out[rows[i].name] = rows[i].value;
        return out;
      },
    },
    cookies: {
      get: function (k) {
        var map = parseCookieHeader(reqHeaders.get("cookie"));
        return Object.prototype.hasOwnProperty.call(map, String(k)) ? map[String(k)] : undefined;
      },
      set: function (k, v) {
        if (!reqMutable) return;
        var map = parseCookieHeader(reqHeaders.get("cookie"));
        map[String(k)] = String(v);
        var s = serializeCookieHeader(map);
        if (s) reqHeaders.set("Cookie", s);
        else reqHeaders.remove("Cookie");
      },
      remove: function (k) {
        if (!reqMutable) return;
        var map = parseCookieHeader(reqHeaders.get("cookie"));
        delete map[String(k)];
        var s = serializeCookieHeader(map);
        if (s) reqHeaders.set("Cookie", s);
        else reqHeaders.remove("Cookie");
      },
      toObject: function () {
        return parseCookieHeader(reqHeaders.get("cookie"));
      },
    },
  };

  var assertions = [];
  var pendingTests = [];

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
    var idx = assertions.length;
    assertions.push({ name: String(name), passed: true, error: null });
    try {
      var res = fn();
      if (res && typeof res.then === "function") {
        pendingTests.push(
          Promise.resolve(res).then(
            function () {},
            function (err) {
              assertions[idx].passed = false;
              assertions[idx].error = err && err.message ? String(err.message) : String(err);
            }
          )
        );
      }
    } catch (err) {
      assertions[idx].passed = false;
      assertions[idx].error = err && err.message ? String(err.message) : String(err);
    }
  }

  function normalizeHeaderEntries(input) {
    if (!input) return [];
    if (Array.isArray(input)) {
      return input.map(function (h) {
        return { name: String(h.name || h.key || ""), value: String(h.value || "") };
      }).filter(function (h) { return h.name; });
    }
    if (typeof input === "object") {
      return Object.keys(input).map(function (k) {
        return { name: String(k), value: String(input[k] == null ? "" : input[k]) };
      });
    }
    return [];
  }

  function sleepFn(ms) {
    var d = Math.max(0, Math.min(15000, Number(ms) || 0));
    return Promise.resolve().then(function () {
      __mw_sleep(Math.round(d));
    });
  }

  function fetchFn(urlOrInit, initOpts) {
    return Promise.resolve().then(function () {
      var opts = typeof urlOrInit === "string"
        ? Object.assign({ url: urlOrInit }, initOpts || {})
        : Object.assign({}, urlOrInit || {});
      var bodyVal = opts.body;
      var bodyStr = "";
      var headersList = normalizeHeaderEntries(opts.headers);
      if (bodyVal !== undefined && bodyVal !== null) {
        if (typeof bodyVal === "string") {
          bodyStr = bodyVal;
        } else {
          bodyStr = JSON.stringify(bodyVal);
          if (!headersList.some(function (h) { return h.name.toLowerCase() === "content-type"; })) {
            headersList.push({ name: "Content-Type", value: "application/json" });
          }
        }
      }
      var raw = __mw_fetch(JSON.stringify({
        url: String(opts.url || ""),
        method: String(opts.method || "GET").toUpperCase(),
        headers: headersList,
        body: bodyStr,
        timeoutMs: typeof opts.timeoutMs === "number" ? Math.round(opts.timeoutMs) : 0,
      }));
      var d = unwrapHostResult(raw);
      var hdrs = makeHeaders(d.headers || [], false);
      var txt = String(d.body || "");
      return {
        ok: d.status >= 200 && d.status < 400,
        status: d.status,
        code: d.status,
        statusText: String(d.statusText || ""),
        headers: hdrs,
        body: txt,
        text: function () { return txt; },
        json: function () { return JSON.parse(txt); },
      };
    });
  }

  function normalizePostmanRequest(reqOrUrl) {
    if (typeof reqOrUrl === "string") return { url: reqOrUrl, method: "GET" };
    var o = reqOrUrl || {};
    var url = typeof o.url === "string" ? o.url : (o.url && o.url.raw ? String(o.url.raw) : "");
    var headers = normalizeHeaderEntries(o.header || o.headers);
    var body = "";
    if (typeof o.body === "string") {
      body = o.body;
    } else if (o.body && typeof o.body === "object") {
      if (typeof o.body.raw === "string") body = o.body.raw;
      else if (Array.isArray(o.body.urlencoded)) {
        body = o.body.urlencoded.map(function (kv) {
          return __mw_url_enc(String(kv.key || "")) + "=" + __mw_url_enc(String(kv.value || ""));
        }).join("&");
      } else {
        body = JSON.stringify(o.body);
      }
    }
    return { url: url, method: o.method || "GET", headers: headers, body: body, timeoutMs: o.timeoutMs || 0 };
  }

  var respMutable = init.phase === "capture_response";
  var respObj = null;
  var respHeaders = null;
  var respBodyModified = false;
  if ((init.phase === "post" || init.phase === "capture_response") && init.response) {
    respHeaders = makeHeaders(init.response.headers, respMutable);
    var respCookies = makeHeaders(init.response.cookies || [], false);
    var rawBody = String(init.response.body || "");
    var parsedJsonCache = undefined;
    var parsedJsonLoaded = false;
    respObj = {
      status: init.response.status,
      code: init.response.status,
      statusText: String(init.response.statusText || ""),
      durationMs: init.response.durationMs || 0,
      responseTime: init.response.durationMs || 0,
      sizeBytes: init.response.sizeBytes || rawBody.length,
      get body() { return rawBody; },
      set body(v) {
        if (!respMutable) return;
        rawBody = String(v == null ? "" : v);
        parsedJsonLoaded = false;
        respBodyModified = true;
      },
      text: function () { return rawBody; },
      json: function () {
        if (!parsedJsonLoaded) {
          parsedJsonLoaded = true;
          parsedJsonCache = JSON.parse(rawBody);
        }
        return parsedJsonCache;
      },
      setJson: function (obj) {
        if (!respMutable) return;
        rawBody = typeof obj === "string" ? obj : JSON.stringify(obj);
        parsedJsonLoaded = false;
        respBodyModified = true;
        if (!respHeaders.has("content-type")) {
          respHeaders.set("Content-Type", "application/json");
        }
      },
      headers: respHeaders,
      cookies: respCookies,
    };
  }

  var mockResponseObj = null;
  function respondFn(opts) {
    if (init.phase !== "capture_request") {
      throw new Error("ctx.respond 仅可在抓包请求阶段 (onRequest) 调用");
    }
    var o = opts || {};
    var hdrs = normalizeHeaderEntries(o.headers);
    var bodyText = "";
    if (o.json !== undefined) {
      bodyText = typeof o.json === "string" ? o.json : JSON.stringify(o.json);
      if (!hdrs.some(function (h) { return h.name.toLowerCase() === "content-type"; })) {
        hdrs.push({ name: "Content-Type", value: "application/json; charset=utf-8" });
      }
    } else if (o.body !== undefined && o.body !== null) {
      bodyText = typeof o.body === "string" ? o.body : JSON.stringify(o.body);
    }
    mockResponseObj = {
      status: Number(o.status || 200),
      statusText: String(o.statusText || "OK"),
      headers: hdrs,
      body: bodyText,
    };
  }

  var ctx = {
    phase: init.phase,
    env: envStore,
    globals: globalStore,
    crypto: cryptoApi,
    mock: mockApi,
    request: reqObj,
    response: respObj,
    sleep: sleepFn,
    fetch: fetchFn,
    respond: respondFn,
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
    sendRequest: function (reqOrUrl, cb) {
      return fetchFn(normalizePostmanRequest(reqOrUrl)).then(
        function (res) {
          if (typeof cb === "function") cb(null, res);
          return res;
        },
        function (err) {
          if (typeof cb === "function") {
            cb(err, null);
            return null;
          }
          throw err;
        }
      );
    },
    test: runTest,
    expect: function (v) { return makeExpect(v, false); },
  };

  globalThis.ctx = ctx;
  globalThis.pm = pm;
  globalThis.sleep = sleepFn;

  globalThis.__miowire_await_tests__ = function () {
    if (!pendingTests.length) return Promise.resolve();
    var batch = pendingTests.slice();
    pendingTests = [];
    return Promise.all(batch).then(function () {});
  };

  globalThis.__miowire_collect__ = function () {
    return JSON.stringify({
      request: {
        method: String(reqObj.method || "GET"),
        url: String(reqObj.url || ""),
        body: String(reqObj.body == null ? "" : reqObj.body),
        headers: reqHeaders.__list(),
      },
      response: respObj
        ? {
            status: Number(respObj.status || 200),
            headers: respHeaders ? respHeaders.__list() : [],
            body: String(respObj.body == null ? "" : respObj.body),
            bodyModified: respBodyModified,
          }
        : null,
      mockResponse: mockResponseObj,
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
    response: Option<CollectedCaptureResponse>,
    mock_response: Option<CaptureMockResponse>,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectedCaptureResponse {
    status: u16,
    headers: Vec<HeaderEntry>,
    body: String,
    body_modified: bool,
}

fn setup_runtime(timeout_ms: u64) -> Result<(Runtime, Context, Instant), String> {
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

fn register_host_crypto<'js>(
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

fn adjust_wrapper_line_refs(text: &str) -> String {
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

fn format_caught_error(err: rquickjs::CaughtError<'_>) -> String {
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

fn collect_sandbox_state<'js>(ctx: &rquickjs::Ctx<'js>) -> Option<CollectedPayload> {
    let raw: String = ctx.eval("__miowire_collect__()").ok()?;
    serde_json::from_str(&raw).ok()
}

fn eval_async_user_script<'js>(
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
