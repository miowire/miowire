//! Incremental non-intrusive parsers for WebSocket (RFC 6455) frames and SSE event streams.

use serde::{Deserialize, Serialize};

use crate::store::current_unix_ms;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsFrameRecord {
    pub seq: u64,
    pub direction: String, // "send" | "recv"
    pub opcode: String,    // "text" | "binary" | "ping" | "pong" | "close" | "continuation"
    pub fin: bool,
    pub length: usize,
    pub timestamp_ms: u64,
    pub preview: String,
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SseEventRecord {
    pub seq: u64,
    pub id: Option<String>,
    pub event: Option<String>,
    pub data: String,
    pub timestamp_ms: u64,
}

pub struct WsFrameParser {
    direction: &'static str,
    buf: Vec<u8>,
}

impl WsFrameParser {
    pub fn new(direction: &'static str) -> Self {
        Self {
            direction,
            buf: Vec::with_capacity(4096),
        }
    }

    pub fn feed<F>(&mut self, chunk: &[u8], mut on_frame: F)
    where
        F: FnMut(WsFrameRecord),
    {
        self.buf.extend_from_slice(chunk);
        loop {
            if self.buf.len() < 2 {
                break;
            }
            let b0 = self.buf[0];
            let b1 = self.buf[1];
            let fin = (b0 & 0x80) != 0;
            let raw_op = b0 & 0x0F;
            let masked = (b1 & 0x80) != 0;
            let mut pos = 2usize;

            let payload_len: usize = match b1 & 0x7F {
                126 => {
                    if self.buf.len() < pos + 2 {
                        break;
                    }
                    let len = u16::from_be_bytes([self.buf[pos], self.buf[pos + 1]]) as usize;
                    pos += 2;
                    len
                }
                127 => {
                    if self.buf.len() < pos + 8 {
                        break;
                    }
                    let mut arr = [0u8; 8];
                    arr.copy_from_slice(&self.buf[pos..pos + 8]);
                    pos += 8;
                    let len64 = u64::from_be_bytes(arr);
                    if len64 > 32 * 1024 * 1024 {
                        self.buf.clear();
                        break;
                    }
                    len64 as usize
                }
                n => n as usize,
            };

            let mask = if masked {
                if self.buf.len() < pos + 4 {
                    break;
                }
                let m = [
                    self.buf[pos],
                    self.buf[pos + 1],
                    self.buf[pos + 2],
                    self.buf[pos + 3],
                ];
                pos += 4;
                Some(m)
            } else {
                None
            };

            if self.buf.len() < pos + payload_len {
                break;
            }

            let mut payload = self.buf[pos..pos + payload_len].to_vec();
            self.buf.drain(..pos + payload_len);

            if let Some(m) = mask {
                for (i, byte) in payload.iter_mut().enumerate() {
                    *byte ^= m[i & 3];
                }
            }

            let opcode = match raw_op {
                0x0 => "continuation",
                0x1 => "text",
                0x2 => "binary",
                0x8 => "close",
                0x9 => "ping",
                0xA => "pong",
                _ => "binary",
            }
            .to_owned();

            let is_binary = raw_op == 0x2;
            let preview = if raw_op == 0x8 && payload.len() >= 2 {
                let code = u16::from_be_bytes([payload[0], payload[1]]);
                let reason = String::from_utf8_lossy(&payload[2..]);
                if reason.is_empty() {
                    format!("close ({code})")
                } else {
                    format!("close ({code}): {reason}")
                }
            } else if is_binary {
                let take = payload.len().min(96);
                let mut hex = String::with_capacity(take * 3);
                for (i, b) in payload[..take].iter().enumerate() {
                    use std::fmt::Write;
                    if i > 0 {
                        hex.push(' ');
                    }
                    let _ = write!(&mut hex, "{b:02X}");
                }
                if payload.len() > take {
                    hex.push_str(" …");
                }
                hex
            } else {
                const MAX_PREVIEW: usize = 8192;
                let slice = &payload[..payload.len().min(MAX_PREVIEW)];
                let mut text = String::from_utf8_lossy(slice).into_owned();
                if payload.len() > MAX_PREVIEW {
                    text.push_str("…");
                }
                text
            };

            on_frame(WsFrameRecord {
                seq: 0,
                direction: self.direction.to_owned(),
                opcode,
                fin,
                length: payload_len,
                timestamp_ms: current_unix_ms(),
                preview,
                is_binary,
            });
        }
    }
}

pub struct SseStreamParser {
    line_buf: String,
    cur_id: Option<String>,
    cur_event: Option<String>,
    cur_data: Vec<String>,
}

impl SseStreamParser {
    pub fn new() -> Self {
        Self {
            line_buf: String::new(),
            cur_id: None,
            cur_event: None,
            cur_data: Vec::new(),
        }
    }

    pub fn feed<F>(&mut self, chunk: &[u8], mut on_event: F)
    where
        F: FnMut(SseEventRecord),
    {
        let text = String::from_utf8_lossy(chunk);
        self.line_buf.push_str(&text);

        while let Some(pos) = self.line_buf.find('\n') {
            let mut line = self.line_buf[..pos].to_owned();
            self.line_buf.drain(..=pos);
            if line.ends_with('\r') {
                line.pop();
            }
            self.process_line(&line, &mut on_event);
        }
    }

    pub fn finish<F>(&mut self, mut on_event: F)
    where
        F: FnMut(SseEventRecord),
    {
        if !self.line_buf.is_empty() {
            let line = std::mem::take(&mut self.line_buf);
            let clean = line.trim_end_matches('\r');
            self.process_line(clean, &mut on_event);
        }
        self.flush_event(&mut on_event);
    }

    fn process_line<F>(&mut self, line: &str, on_event: &mut F)
    where
        F: FnMut(SseEventRecord),
    {
        if line.is_empty() {
            self.flush_event(on_event);
            return;
        }
        if line.starts_with(':') {
            return;
        }
        let (field, value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => self.cur_event = Some(value.to_owned()),
            "data" => self.cur_data.push(value.to_owned()),
            "id" if !value.contains('\0') => self.cur_id = Some(value.to_owned()),
            _ => {}
        }
    }

    fn flush_event<F>(&mut self, on_event: &mut F)
    where
        F: FnMut(SseEventRecord),
    {
        if self.cur_data.is_empty() && self.cur_event.is_none() {
            return;
        }
        let data = self.cur_data.join("\n");
        let ev = SseEventRecord {
            seq: 0,
            id: self.cur_id.take(),
            event: self.cur_event.take(),
            data,
            timestamp_ms: current_unix_ms(),
        };
        self.cur_data.clear();
        on_event(ev);
    }
}
