use std::io::{Read, Write};
use std::num::NonZeroU32;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD as B64_URL};
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use ring::aead::{AES_128_GCM, AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::hmac;
use ring::pbkdf2;
use ring::rand::SystemRandom;
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RSA_PKCS1_SHA256, RsaKeyPair, UnparsedPublicKey};
use serde::Deserialize;
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::{Sha256, Sha384, Sha512};

// ============================================================================
// Crypto, Hashing, Symmetric AES-CBC/GCM, RSA-SHA256 & JWT Helpers
// ============================================================================

pub(super) fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

pub(super) fn decode_hex_bytes(input: &str) -> Result<Vec<u8>, String> {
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

pub(crate) fn sha384_bytes(input: &[u8]) -> [u8; 48] {
    let mut h = Sha384::new();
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

pub(crate) fn sha384_hex(input: &str) -> String {
    hex_lower(&sha384_bytes(input.as_bytes()))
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

pub(super) fn hmac_md5_bytes(secret: &[u8], msg: &[u8]) -> [u8; 16] {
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

pub(super) fn ring_hmac_bytes(alg: hmac::Algorithm, secret: &[u8], msg: &[u8]) -> Vec<u8> {
    let key = hmac::Key::new(alg, secret);
    hmac::sign(&key, msg).as_ref().to_vec()
}

pub(crate) fn hmac_sha256_bytes(secret: &[u8], msg: &[u8]) -> [u8; 32] {
    let tag = ring_hmac_bytes(hmac::HMAC_SHA256, secret, msg);
    let mut out = [0u8; 32];
    out.copy_from_slice(&tag);
    out
}

pub(super) fn percent_encode_str(input: &str) -> String {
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

pub(super) fn percent_decode_str(input: &str) -> String {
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

pub(super) fn aes_encrypt_impl(plain: &str, key_str: &str, opts_json: &str) -> Result<String, String> {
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
        "ecb" | "aes-ecb" | "aes-128-ecb" | "aes-192-ecb" | "aes-256-ecb" => {
            let (nr, rk) = aes_key_expansion(&key_bytes)?;
            let pad_len = 16 - (plain_bytes.len() % 16);
            let mut padded = Vec::with_capacity(plain_bytes.len() + pad_len);
            padded.extend_from_slice(&plain_bytes);
            padded.resize(plain_bytes.len() + pad_len, pad_len as u8);
            let mut out = Vec::with_capacity(padded.len());
            for chunk in padded.chunks_exact(16) {
                let mut blk = [0u8; 16];
                blk.copy_from_slice(chunk);
                out.extend_from_slice(&aes_encrypt_block(nr, &rk, &blk));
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
        other => return Err(format!("不支持的 AES 模式 `{other}`（支持 cbc / ecb / gcm）")),
    };

    let out_enc = if opts.output_encoding.trim().is_empty() {
        "base64"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&cipher, out_enc)
}

pub(super) fn aes_decrypt_impl(cipher_str: &str, key_str: &str, opts_json: &str) -> Result<String, String> {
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
        "ecb" | "aes-ecb" | "aes-128-ecb" | "aes-192-ecb" | "aes-256-ecb" => {
            if cipher_bytes.is_empty() || cipher_bytes.len() % 16 != 0 {
                return Err("AES-ECB 密文长度必须为 16 字节的整数倍".to_owned());
            }
            let (nr, rk) = aes_key_expansion(&key_bytes)?;
            let mut out = Vec::with_capacity(cipher_bytes.len());
            for chunk in cipher_bytes.chunks_exact(16) {
                let mut blk = [0u8; 16];
                blk.copy_from_slice(chunk);
                out.extend_from_slice(&aes_decrypt_block(nr, &rk, &blk));
            }
            let pad = *out.last().unwrap_or(&0) as usize;
            if pad == 0 || pad > 16 || pad > out.len() || !out[out.len() - pad..].iter().all(|&b| b as usize == pad) {
                return Err("AES-ECB PKCS#7 填充校验失败（密钥可能不正确）".to_owned());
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
        other => return Err(format!("不支持的 AES 模式 `{other}`（支持 cbc / ecb / gcm）")),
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

pub(super) fn rsa_sign_sha256_impl(private_pem: &str, msg: &str, output_encoding: &str) -> Result<String, String> {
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

pub(super) fn rsa_verify_sha256_impl(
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

pub(super) fn jwt_decode_json(token: &str) -> Result<String, String> {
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

pub(super) fn jwt_sign_impl(payload_json: &str, secret_or_pem: &str, opts_json: &str) -> Result<String, String> {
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

pub(super) fn jwt_verify_json(token: &str, secret_or_pem: &str) -> String {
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

// ---- PBKDF2 Key Derivation & Gzip Compress/Decompress ----

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Pbkdf2Opts {
    iterations: u32,
    key_len: usize,
    digest: String,
    password_encoding: String,
    salt_encoding: String,
    output_encoding: String,
}

pub(super) fn pbkdf2_impl(password: &str, salt: &str, opts_json: &str) -> Result<String, String> {
    let opts: Pbkdf2Opts = if opts_json.trim().is_empty() || opts_json.trim() == "null" {
        Pbkdf2Opts::default()
    } else {
        serde_json::from_str(opts_json).map_err(|e| format!("PBKDF2 参数无效: {e}"))?
    };
    let pass_bytes = decode_encoded_bytes(password, &opts.password_encoding)?;
    let salt_bytes = decode_encoded_bytes(salt, &opts.salt_encoding)?;
    let iters = if opts.iterations == 0 {
        10_000
    } else {
        opts.iterations.clamp(1, 500_000)
    };
    let iter_nz = NonZeroU32::new(iters).ok_or_else(|| "PBKDF2 iterations 必须 >= 1".to_owned())?;
    let key_len = if opts.key_len == 0 { 32 } else { opts.key_len.clamp(1, 128) };
    let alg = match opts.digest.trim().to_ascii_lowercase().as_str() {
        "" | "sha256" | "sha-256" | "hmac-sha256" => pbkdf2::PBKDF2_HMAC_SHA256,
        "sha384" | "sha-384" | "hmac-sha384" => pbkdf2::PBKDF2_HMAC_SHA384,
        "sha512" | "sha-512" | "hmac-sha512" => pbkdf2::PBKDF2_HMAC_SHA512,
        other => return Err(format!("PBKDF2 不支持的摘要 `{other}`（支持 sha256 / sha384 / sha512）")),
    };
    let mut derived = vec![0u8; key_len];
    pbkdf2::derive(alg, iter_nz, &salt_bytes, &pass_bytes, &mut derived);
    let out_enc = if opts.output_encoding.trim().is_empty() {
        "hex"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&derived, out_enc)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct GzipOpts {
    input_encoding: String,
    output_encoding: String,
}

const MAX_GZIP_SCRIPT_OUT: usize = 4 * 1024 * 1024;

pub(super) fn gzip_compress_impl(input: &str, opts_json: &str) -> Result<String, String> {
    let opts: GzipOpts = if opts_json.trim().is_empty() || opts_json.trim() == "null" {
        GzipOpts::default()
    } else {
        serde_json::from_str(opts_json).map_err(|e| format!("gzipCompress 参数无效: {e}"))?
    };
    let raw = decode_encoded_bytes(input, &opts.input_encoding)?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&raw)
        .map_err(|e| format!("Gzip 压缩写入失败: {e}"))?;
    let compressed = encoder
        .finish()
        .map_err(|e| format!("Gzip 压缩完成失败: {e}"))?;
    let out_enc = if opts.output_encoding.trim().is_empty() {
        "base64"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&compressed, out_enc)
}

pub(super) fn gzip_decompress_impl(input: &str, opts_json: &str) -> Result<String, String> {
    let opts: GzipOpts = if opts_json.trim().is_empty() || opts_json.trim() == "null" {
        GzipOpts::default()
    } else {
        serde_json::from_str(opts_json).map_err(|e| format!("gzipDecompress 参数无效: {e}"))?
    };
    let in_enc = if opts.input_encoding.trim().is_empty() {
        "base64"
    } else {
        opts.input_encoding.trim()
    };
    let compressed = decode_encoded_bytes(input, in_enc)?;
    let decoder = GzDecoder::new(compressed.as_slice());
    let mut out = Vec::new();
    decoder
        .take((MAX_GZIP_SCRIPT_OUT + 1) as u64)
        .read_to_end(&mut out)
        .map_err(|e| format!("Gzip 解压失败: {e}"))?;
    if out.len() > MAX_GZIP_SCRIPT_OUT {
        return Err("Gzip 解压结果超过 4 MB 安全上限".to_owned());
    }
    let out_enc = if opts.output_encoding.trim().is_empty() {
        "utf8"
    } else {
        opts.output_encoding.trim()
    };
    encode_bytes_with(&out, out_enc)
}

