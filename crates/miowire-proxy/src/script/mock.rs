use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::crypto::hex_lower;

static UUID_SEQ: AtomicU64 = AtomicU64::new(1);
static RAND_SEQ: AtomicU64 = AtomicU64::new(1);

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

pub(super) fn rand_hex_string(byte_len: usize) -> String {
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

pub(super) fn mock_generate(kind: &str, arg1: Option<i64>, arg2: Option<i64>) -> Option<String> {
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

