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
    sha384: function (s) { return __mw_sha384(strOf(s)); },
    sha384Base64: function (s) { return __mw_sha384_b64(strOf(s)); },
    hmacSha512Base64: function (secret, msg) { return __mw_hmac_sha512_b64(strOf(secret), strOf(msg)); },
    pbkdf2: function (password, salt, opts) {
      return unwrapHostResult(__mw_pbkdf2(strOf(password), strOf(salt), optJson(opts)));
    },
    gzipCompress: function (s, opts) {
      return unwrapHostResult(__mw_gzip_compress(strOf(s), optJson(opts)));
    },
    gzipDecompress: function (b64, opts) {
      return unwrapHostResult(__mw_gzip_decompress(strOf(b64), optJson(opts)));
    },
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

  // ---- Pure UTF-8 / Binary Codecs & Web Standard TextEncoder / TextDecoder ----
  function utf8EncodeBytes(input) {
    var s = String(input == null ? "" : input);
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff) {
        if (i + 1 < s.length) {
          var c2 = s.charCodeAt(i + 1);
          if (c2 >= 0xdc00 && c2 <= 0xdfff) {
            i++;
            var cp = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00));
            out.push(
              0xf0 | (cp >> 18),
              0x80 | ((cp >> 12) & 0x3f),
              0x80 | ((cp >> 6) & 0x3f),
              0x80 | (cp & 0x3f)
            );
            continue;
          }
        }
        out.push(0xef, 0xbf, 0xbd);
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        out.push(0xef, 0xbf, 0xbd);
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function toByteView(input) {
    if (input == null) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (Array.isArray(input)) return new Uint8Array(input);
    throw new TypeError("TextDecoder.decode 需要 Uint8Array 或 ArrayBuffer");
  }

  function utf8DecodeBytes(input, fatal, ignoreBOM) {
    var bytes = toByteView(input);
    var start = 0;
    if (!ignoreBOM && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      start = 3;
    }
    var out = "";
    function failOrRep() {
      if (fatal) throw new TypeError("无效的 UTF-8 字节序列");
      out += "\ufffd";
    }
    for (var i = start; i < bytes.length; ) {
      var b0 = bytes[i];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
        i += 1;
      } else if ((b0 & 0xe0) === 0xc0) {
        if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || b0 < 0xc2) {
          i += 1;
          failOrRep();
        } else {
          out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
          i += 2;
        }
      } else if ((b0 & 0xf0) === 0xe0) {
        if (
          i + 2 >= bytes.length ||
          (bytes[i + 1] & 0xc0) !== 0x80 ||
          (bytes[i + 2] & 0xc0) !== 0x80 ||
          (b0 === 0xe0 && bytes[i + 1] < 0xa0) ||
          (b0 === 0xed && bytes[i + 1] >= 0xa0)
        ) {
          i += 1;
          failOrRep();
        } else {
          var cp3 = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
          out += String.fromCharCode(cp3);
          i += 3;
        }
      } else if ((b0 & 0xf8) === 0xf0) {
        if (
          i + 3 >= bytes.length ||
          (bytes[i + 1] & 0xc0) !== 0x80 ||
          (bytes[i + 2] & 0xc0) !== 0x80 ||
          (bytes[i + 3] & 0xc0) !== 0x80 ||
          (b0 === 0xf0 && bytes[i + 1] < 0x90) ||
          b0 > 0xf4 ||
          (b0 === 0xf4 && bytes[i + 1] >= 0x90)
        ) {
          i += 1;
          failOrRep();
        } else {
          var cp4 =
            ((b0 & 0x07) << 18) |
            ((bytes[i + 1] & 0x3f) << 12) |
            ((bytes[i + 2] & 0x3f) << 6) |
            (bytes[i + 3] & 0x3f);
          cp4 -= 0x10000;
          out += String.fromCharCode(0xd800 + (cp4 >> 10), 0xdc00 + (cp4 & 0x3ff));
          i += 4;
        }
      } else {
        i += 1;
        failOrRep();
      }
    }
    return out;
  }

  function TextEncoderCtor() {
    this.encoding = "utf-8";
  }
  TextEncoderCtor.prototype.encode = function (str) {
    return utf8EncodeBytes(str == null ? "" : str);
  };
  TextEncoderCtor.prototype.encodeInto = function (str, dest) {
    var src = utf8EncodeBytes(str == null ? "" : str);
    var written = Math.min(src.length, dest ? dest.length : 0);
    for (var i = 0; i < written; i++) dest[i] = src[i];
    return { read: String(str == null ? "" : str).length, written: written };
  };

  function TextDecoderCtor(label, opts) {
    var enc = String(label || "utf-8").trim().toLowerCase();
    if (enc !== "utf-8" && enc !== "utf8" && enc !== "unicode-1-1-utf-8") {
      throw new RangeError("TextDecoder 暂仅支持 utf-8 编码，收到: " + label);
    }
    var o = opts || {};
    this.encoding = "utf-8";
    this.fatal = Boolean(o.fatal);
    this.ignoreBOM = Boolean(o.ignoreBOM);
  }
  TextDecoderCtor.prototype.decode = function (input) {
    if (input === undefined) return "";
    return utf8DecodeBytes(input, this.fatal, this.ignoreBOM);
  };

  globalThis.TextEncoder = TextEncoderCtor;
  globalThis.TextDecoder = TextDecoderCtor;

  var HEX_DIGITS = "0123456789abcdef";
  var B64_STD_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var B64_URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  function bytesToHex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      out += HEX_DIGITS[(b >>> 4) & 0xf] + HEX_DIGITS[b & 0xf];
    }
    return out;
  }

  function hexToBytes(hexStr) {
    var clean = String(hexStr == null ? "" : hexStr).replace(/[\s:-]/g, "");
    if (clean.length % 2 !== 0) throw new Error("Hex 字符串长度必须为偶数");
    var out = new Uint8Array(clean.length / 2);
    for (var i = 0; i < out.length; i++) {
      var byteVal = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
      if (isNaN(byteVal)) throw new Error("无效的 Hex 字符");
      out[i] = byteVal;
    }
    return out;
  }

  function bytesToBase64(bytes, urlSafe) {
    var alpha = urlSafe ? B64_URL_CHARS : B64_STD_CHARS;
    var out = "";
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var has1 = i + 1 < bytes.length;
      var has2 = i + 2 < bytes.length;
      var b1 = has1 ? bytes[i + 1] : 0;
      var b2 = has2 ? bytes[i + 2] : 0;
      var trip = (b0 << 16) | (b1 << 8) | b2;
      out += alpha[(trip >>> 18) & 0x3f];
      out += alpha[(trip >>> 12) & 0x3f];
      out += has1 ? alpha[(trip >>> 6) & 0x3f] : (urlSafe ? "" : "=");
      out += has2 ? alpha[trip & 0x3f] : (urlSafe ? "" : "=");
    }
    return out;
  }

  function base64ToBytes(b64Str) {
    var clean = String(b64Str == null ? "" : b64Str)
      .replace(/[\s]/g, "")
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    while (clean.length % 4 !== 0) clean += "=";
    var out = [];
    for (var i = 0; i < clean.length; i += 4) {
      var c0 = B64_STD_CHARS.indexOf(clean[i]);
      var c1 = B64_STD_CHARS.indexOf(clean[i + 1]);
      var p2 = clean[i + 2] === "=";
      var p3 = clean[i + 3] === "=";
      var c2 = p2 ? 0 : B64_STD_CHARS.indexOf(clean[i + 2]);
      var c3 = p3 ? 0 : B64_STD_CHARS.indexOf(clean[i + 3]);
      if (c0 < 0 || c1 < 0 || (!p2 && c2 < 0) || (!p3 && c3 < 0)) {
        throw new Error("无效的 Base64 字符");
      }
      var trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      out.push((trip >>> 16) & 0xff);
      if (!p2) out.push((trip >>> 8) & 0xff);
      if (!p3) out.push(trip & 0xff);
    }
    return new Uint8Array(out);
  }

  // ---- Web Standard URLSearchParams & URL ----
  function decodeQueryAtom(raw) {
    var s = String(raw || "").replace(/\+/g, " ");
    try {
      return decodeURIComponent(s);
    } catch (_) {
      return __mw_url_dec(s);
    }
  }

  function encodeQueryAtom(str) {
    return encodeURIComponent(String(str == null ? "" : str))
      .replace(/[!'()*]/g, function (ch) {
        return "%" + ch.charCodeAt(0).toString(16).toUpperCase();
      });
  }

  function URLSearchParamsCtor(initVal) {
    this._entries = [];
    this._onChange = null;
    this._resetFrom(initVal);
  }
  URLSearchParamsCtor.prototype._notify = function () {
    if (typeof this._onChange === "function") this._onChange();
  };
  URLSearchParamsCtor.prototype._resetFrom = function (initVal) {
    this._entries = [];
    if (initVal == null || initVal === "") return;
    if (initVal instanceof URLSearchParamsCtor) {
      for (var i = 0; i < initVal._entries.length; i++) {
        this._entries.push([initVal._entries[i][0], initVal._entries[i][1]]);
      }
    } else if (typeof initVal === "string") {
      var s = initVal.charAt(0) === "?" ? initVal.slice(1) : initVal;
      if (!s) return;
      var parts = s.split("&");
      for (var j = 0; j < parts.length; j++) {
        var seg = parts[j];
        if (!seg) continue;
        var eq = seg.indexOf("=");
        if (eq < 0) {
          this._entries.push([decodeQueryAtom(seg), ""]);
        } else {
          this._entries.push([decodeQueryAtom(seg.slice(0, eq)), decodeQueryAtom(seg.slice(eq + 1))]);
        }
      }
    } else if (Array.isArray(initVal)) {
      for (var k = 0; k < initVal.length; k++) {
        var pair = initVal[k];
        if (!Array.isArray(pair) || pair.length < 2) {
          throw new TypeError("URLSearchParams 数组项必须为 [key, value]");
        }
        this._entries.push([String(pair[0]), String(pair[1])]);
      }
    } else if (typeof initVal === "object") {
      var keys = Object.keys(initVal);
      for (var m = 0; m < keys.length; m++) {
        this._entries.push([String(keys[m]), String(initVal[keys[m]])]);
      }
    }
  };
  Object.defineProperty(URLSearchParamsCtor.prototype, "size", {
    get: function () { return this._entries.length; },
  });
  URLSearchParamsCtor.prototype.append = function (name, value) {
    this._entries.push([String(name), String(value)]);
    this._notify();
  };
  URLSearchParamsCtor.prototype.delete = function (name, value) {
    var k = String(name);
    var hasVal = arguments.length >= 2 && value !== undefined;
    var v = hasVal ? String(value) : "";
    this._entries = this._entries.filter(function (e) {
      if (e[0] !== k) return true;
      return hasVal ? e[1] !== v : false;
    });
    this._notify();
  };
  URLSearchParamsCtor.prototype.get = function (name) {
    var k = String(name);
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i][0] === k) return this._entries[i][1];
    }
    return null;
  };
  URLSearchParamsCtor.prototype.getAll = function (name) {
    var k = String(name);
    var out = [];
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i][0] === k) out.push(this._entries[i][1]);
    }
    return out;
  };
  URLSearchParamsCtor.prototype.has = function (name, value) {
    var k = String(name);
    var hasVal = arguments.length >= 2 && value !== undefined;
    var v = hasVal ? String(value) : "";
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i][0] === k && (!hasVal || this._entries[i][1] === v)) return true;
    }
    return false;
  };
  URLSearchParamsCtor.prototype.set = function (name, value) {
    var k = String(name);
    var v = String(value);
    var next = [];
    var placed = false;
    for (var i = 0; i < this._entries.length; i++) {
      if (this._entries[i][0] === k) {
        if (!placed) {
          next.push([k, v]);
          placed = true;
        }
      } else {
        next.push(this._entries[i]);
      }
    }
    if (!placed) next.push([k, v]);
    this._entries = next;
    this._notify();
  };
  URLSearchParamsCtor.prototype.sort = function () {
    this._entries.sort(function (a, b) {
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    this._notify();
  };
  URLSearchParamsCtor.prototype.toString = function () {
    var parts = [];
    for (var i = 0; i < this._entries.length; i++) {
      parts.push(encodeQueryAtom(this._entries[i][0]) + "=" + encodeQueryAtom(this._entries[i][1]));
    }
    return parts.join("&");
  };
  URLSearchParamsCtor.prototype.keys = function () {
    return this._entries.map(function (e) { return e[0]; }).values();
  };
  URLSearchParamsCtor.prototype.values = function () {
    return this._entries.map(function (e) { return e[1]; }).values();
  };
  URLSearchParamsCtor.prototype.entries = function () {
    return this._entries.map(function (e) { return [e[0], e[1]]; }).values();
  };
  URLSearchParamsCtor.prototype[Symbol.iterator] = function () {
    return this.entries();
  };
  URLSearchParamsCtor.prototype.forEach = function (cb, thisArg) {
    for (var i = 0; i < this._entries.length; i++) {
      cb.call(thisArg, this._entries[i][1], this._entries[i][0], this);
    }
  };
  globalThis.URLSearchParams = URLSearchParamsCtor;

  function parseRawUrlParts(rawInput, baseInput) {
    var input = String(rawInput == null ? "" : rawInput).trim();
    if (!input && baseInput === undefined) throw new TypeError("无效的 URL: " + input);
    var schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(\/\/)?(.*)$/.exec(input);
    var protocol = "";
    var rest = "";
    if (schemeMatch && schemeMatch[2] === "//") {
      protocol = schemeMatch[1].toLowerCase() + ":";
      rest = schemeMatch[3];
    } else if (baseInput !== undefined) {
      var base = baseInput instanceof URLCtor ? baseInput : new URLCtor(String(baseInput));
      if (!input) return parseRawUrlParts(base.href);
      if (input.slice(0, 2) === "//") {
        protocol = base.protocol;
        rest = input.slice(2);
      } else {
        var resolvedBase = base.protocol + "//" + (base.username ? base.username + (base.password ? ":" + base.password : "") + "@" : "") + base.host;
        var basePath = base.pathname || "/";
        if (input.charAt(0) === "/") {
          return parseRawUrlParts(resolvedBase + input);
        } else if (input.charAt(0) === "?") {
          return parseRawUrlParts(resolvedBase + basePath + input);
        } else if (input.charAt(0) === "#") {
          return parseRawUrlParts(resolvedBase + basePath + base.search + input);
        } else {
          var slash = basePath.lastIndexOf("/");
          var prefix = slash >= 0 ? basePath.slice(0, slash + 1) : "/";
          return parseRawUrlParts(resolvedBase + prefix + input);
        }
      }
    } else {
      throw new TypeError("无效的 URL: " + input);
    }

    var hashIdx = rest.indexOf("#");
    var hash = "";
    if (hashIdx >= 0) {
      hash = rest.slice(hashIdx);
      rest = rest.slice(0, hashIdx);
    }
    var qIdx = rest.indexOf("?");
    var search = "";
    if (qIdx >= 0) {
      search = rest.slice(qIdx);
      rest = rest.slice(0, qIdx);
    }
    var pathIdx = rest.indexOf("/");
    var authority = pathIdx >= 0 ? rest.slice(0, pathIdx) : rest;
    var pathname = pathIdx >= 0 ? rest.slice(pathIdx) : "/";

    var segs = pathname.split("/");
    var norm = [];
    for (var i = 0; i < segs.length; i++) {
      if (segs[i] === "." || (segs[i] === "" && i > 0 && i < segs.length - 1)) continue;
      if (segs[i] === "..") {
        if (norm.length > 0 && norm[norm.length - 1] !== "") norm.pop();
      } else {
        norm.push(segs[i]);
      }
    }
    pathname = norm.join("/");
    if (pathname.charAt(0) !== "/") pathname = "/" + pathname;

    var username = "";
    var password = "";
    var atIdx = authority.lastIndexOf("@");
    var hostPort = authority;
    if (atIdx >= 0) {
      var userInfo = authority.slice(0, atIdx);
      hostPort = authority.slice(atIdx + 1);
      var colIdx = userInfo.indexOf(":");
      if (colIdx >= 0) {
        username = userInfo.slice(0, colIdx);
        password = userInfo.slice(colIdx + 1);
      } else {
        username = userInfo;
      }
    }

    var hostname = hostPort;
    var port = "";
    if (hostPort.charAt(0) === "[") {
      var rb = hostPort.indexOf("]");
      if (rb < 0) throw new TypeError("无效的 IPv6 主机名: " + hostPort);
      hostname = hostPort.slice(0, rb + 1);
      if (hostPort.charAt(rb + 1) === ":") port = hostPort.slice(rb + 2);
    } else {
      var pCol = hostPort.lastIndexOf(":");
      if (pCol >= 0) {
        hostname = hostPort.slice(0, pCol);
        port = hostPort.slice(pCol + 1);
      }
    }
    if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443")) {
      port = "";
    }
    hostname = hostname.toLowerCase();
    if (!hostname) throw new TypeError("URL 缺少主机名: " + input);

    return {
      protocol: protocol,
      username: username,
      password: password,
      hostname: hostname,
      port: port,
      pathname: pathname,
      search: search === "?" ? "" : search,
      hash: hash === "#" ? "" : hash,
    };
  }

  function URLCtor(input, base) {
    var parts = parseRawUrlParts(input, base);
    this._protocol = parts.protocol;
    this._username = parts.username;
    this._password = parts.password;
    this._hostname = parts.hostname;
    this._port = parts.port;
    this._pathname = parts.pathname;
    this._search = parts.search;
    this._hash = parts.hash;
    var self = this;
    this._searchParams = new URLSearchParamsCtor(parts.search);
    this._searchParams._onChange = function () {
      var qs = self._searchParams.toString();
      self._search = qs ? "?" + qs : "";
    };
  }
  Object.defineProperties(URLCtor.prototype, {
    protocol: {
      get: function () { return this._protocol; },
      set: function (v) {
        var s = String(v || "").replace(/:+$/, "").toLowerCase();
        if (s) this._protocol = s + ":";
      },
    },
    username: {
      get: function () { return this._username; },
      set: function (v) { this._username = String(v || ""); },
    },
    password: {
      get: function () { return this._password; },
      set: function (v) { this._password = String(v || ""); },
    },
    hostname: {
      get: function () { return this._hostname; },
      set: function (v) { if (v) this._hostname = String(v).toLowerCase(); },
    },
    port: {
      get: function () { return this._port; },
      set: function (v) {
        var s = String(v == null ? "" : v).trim();
        if ((this._protocol === "http:" && s === "80") || (this._protocol === "https:" && s === "443")) {
          s = "";
        }
        this._port = s;
      },
    },
    host: {
      get: function () { return this._hostname + (this._port ? ":" + this._port : ""); },
      set: function (v) {
        var s = String(v || "");
        var col = s.lastIndexOf(":");
        if (col >= 0 && s.charAt(0) !== "[") {
          this.hostname = s.slice(0, col);
          this.port = s.slice(col + 1);
        } else {
          this.hostname = s;
          this.port = "";
        }
      },
    },
    origin: {
      get: function () { return this._protocol + "//" + this.host; },
    },
    pathname: {
      get: function () { return this._pathname; },
      set: function (v) {
        var s = String(v == null ? "/" : v);
        this._pathname = s.charAt(0) === "/" ? s : "/" + s;
      },
    },
    search: {
      get: function () { return this._search; },
      set: function (v) {
        var s = String(v == null ? "" : v);
        if (s && s.charAt(0) !== "?") s = "?" + s;
        this._search = s === "?" ? "" : s;
        var prevCb = this._searchParams._onChange;
        this._searchParams._onChange = null;
        this._searchParams._resetFrom(this._search);
        this._searchParams._onChange = prevCb;
      },
    },
    searchParams: {
      get: function () { return this._searchParams; },
    },
    hash: {
      get: function () { return this._hash; },
      set: function (v) {
        var s = String(v == null ? "" : v);
        if (s && s.charAt(0) !== "#") s = "#" + s;
        this._hash = s === "#" ? "" : s;
      },
    },
    href: {
      get: function () {
        var auth = this._username
          ? this._username + (this._password ? ":" + this._password : "") + "@"
          : "";
        return this._protocol + "//" + auth + this.host + this._pathname + this._search + this._hash;
      },
      set: function (v) {
        var parts = parseRawUrlParts(v);
        this._protocol = parts.protocol;
        this._username = parts.username;
        this._password = parts.password;
        this._hostname = parts.hostname;
        this._port = parts.port;
        this._pathname = parts.pathname;
        this._search = parts.search;
        this._hash = parts.hash;
        var prevCb = this._searchParams._onChange;
        this._searchParams._onChange = null;
        this._searchParams._resetFrom(parts.search);
        this._searchParams._onChange = prevCb;
      },
    },
  });
  URLCtor.prototype.toString = function () { return this.href; };
  URLCtor.prototype.toJSON = function () { return this.href; };
  globalThis.URL = URLCtor;

  // ---- CryptoJS Compatibility Layer (lossless WordArray over Rust crypto) ----
  function WordArray(bytes) {
    this._bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    this.sigBytes = this._bytes.length;
    var words = [];
    for (var i = 0; i < this._bytes.length; i += 4) {
      var w =
        ((this._bytes[i] || 0) << 24) |
        ((this._bytes[i + 1] || 0) << 16) |
        ((this._bytes[i + 2] || 0) << 8) |
        (this._bytes[i + 3] || 0);
      words.push(w);
    }
    this.words = words;
  }
  WordArray.prototype._isWordArray = true;
  WordArray.prototype.toString = function (encoder) {
    var enc = encoder || CryptoJSObj.enc.Hex;
    return enc.stringify(this);
  };
  WordArray.prototype.clone = function () {
    return new WordArray(new Uint8Array(this._bytes));
  };
  WordArray.prototype.concat = function (other) {
    var b2 = other && other._isWordArray ? other._bytes : utf8EncodeBytes(other);
    var merged = new Uint8Array(this._bytes.length + b2.length);
    merged.set(this._bytes, 0);
    merged.set(b2, this._bytes.length);
    return new WordArray(merged);
  };

  function makeWordArrayFromWords(words, sigBytes) {
    var wArr = Array.isArray(words) ? words : [];
    var len = sigBytes != null ? sigBytes : wArr.length * 4;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      bytes[i] = (wArr[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
    }
    return new WordArray(bytes);
  }

  function cjsInputString(val) {
    if (val && val._isWordArray) return utf8DecodeBytes(val._bytes, false, false);
    return strOf(val);
  }

  var CryptoJSEnc = {
    Hex: {
      parse: function (s) { return new WordArray(hexToBytes(s)); },
      stringify: function (wa) { return bytesToHex(wa._bytes); },
    },
    Base64: {
      parse: function (s) { return new WordArray(base64ToBytes(s)); },
      stringify: function (wa) { return bytesToBase64(wa._bytes, false); },
    },
    Base64url: {
      parse: function (s) { return new WordArray(base64ToBytes(s)); },
      stringify: function (wa) { return bytesToBase64(wa._bytes, true); },
    },
    Utf8: {
      parse: function (s) { return new WordArray(utf8EncodeBytes(s)); },
      stringify: function (wa) { return utf8DecodeBytes(wa._bytes, false, false); },
    },
    Latin1: {
      parse: function (s) {
        var str = strOf(s);
        var bytes = new Uint8Array(str.length);
        for (var i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
        return new WordArray(bytes);
      },
      stringify: function (wa) {
        var out = "";
        for (var i = 0; i < wa._bytes.length; i++) out += String.fromCharCode(wa._bytes[i]);
        return out;
      },
    },
  };

  function resolveCjsAesParams(key, cfg) {
    var o = cfg || {};
    var keyStr;
    var keyEnc;
    if (key && key._isWordArray) {
      keyStr = bytesToHex(key._bytes);
      keyEnc = "hex";
    } else {
      keyStr = strOf(key);
      keyEnc = "utf8";
    }
    var ivStr = "";
    var ivEnc = "utf8";
    if (o.iv != null) {
      if (o.iv._isWordArray) {
        ivStr = bytesToHex(o.iv._bytes);
        ivEnc = "hex";
      } else {
        ivStr = strOf(o.iv);
        ivEnc = "utf8";
      }
    }
    var mode = "cbc";
    if (o.mode === "ecb" || o.mode === "ECB") mode = "ecb";
    return {
      keyStr: keyStr,
      keyEnc: keyEnc,
      ivStr: ivStr,
      ivEnc: ivEnc,
      mode: mode,
    };
  }

  var CryptoJSObj = {
    lib: {
      WordArray: {
        create: function (words, sigBytes) { return makeWordArrayFromWords(words, sigBytes); },
        random: function (nBytes) { return new WordArray(hexToBytes(cryptoApi.randomBytes(nBytes == null ? 16 : nBytes))); },
      },
    },
    enc: CryptoJSEnc,
    mode: { CBC: "cbc", ECB: "ecb" },
    pad: { Pkcs7: "pkcs7", ZeroPadding: "zeropadding", NoPadding: "nopadding" },
    format: { OpenSSL: "openssl", Hex: "hex" },
    algo: {
      MD5: "md5",
      SHA1: "sha1",
      SHA256: "sha256",
      SHA384: "sha384",
      SHA512: "sha512",
    },
    MD5: function (msg) { return CryptoJSEnc.Hex.parse(cryptoApi.md5(cjsInputString(msg))); },
    SHA1: function (msg) { return CryptoJSEnc.Hex.parse(cryptoApi.sha1(cjsInputString(msg))); },
    SHA256: function (msg) { return CryptoJSEnc.Hex.parse(cryptoApi.sha256(cjsInputString(msg))); },
    SHA384: function (msg) { return CryptoJSEnc.Hex.parse(cryptoApi.sha384(cjsInputString(msg))); },
    SHA512: function (msg) { return CryptoJSEnc.Hex.parse(cryptoApi.sha512(cjsInputString(msg))); },
    // Note: CryptoJS Hmac*(message, secret) reverses MioWire's (secret, message) argument order.
    HmacMD5: function (msg, secret) {
      return CryptoJSEnc.Hex.parse(cryptoApi.hmacMd5(cjsInputString(secret), cjsInputString(msg)));
    },
    HmacSHA1: function (msg, secret) {
      return CryptoJSEnc.Hex.parse(cryptoApi.hmacSha1(cjsInputString(secret), cjsInputString(msg)));
    },
    HmacSHA256: function (msg, secret) {
      return CryptoJSEnc.Hex.parse(cryptoApi.hmacSha256(cjsInputString(secret), cjsInputString(msg)));
    },
    HmacSHA384: function (msg, secret) {
      return CryptoJSEnc.Hex.parse(cryptoApi.hmacSha384(cjsInputString(secret), cjsInputString(msg)));
    },
    HmacSHA512: function (msg, secret) {
      return CryptoJSEnc.Hex.parse(cryptoApi.hmacSha512(cjsInputString(secret), cjsInputString(msg)));
    },
    PBKDF2: function (password, salt, cfg) {
      var o = cfg || {};
      var keyLen = o.keyLen != null ? Number(o.keyLen) : o.keySize != null ? Number(o.keySize) * 4 : 16;
      var digest = typeof o.hasher === "string" ? o.hasher : "sha256";
      var passStr = password && password._isWordArray ? bytesToHex(password._bytes) : strOf(password);
      var passEnc = password && password._isWordArray ? "hex" : "utf8";
      var saltStr = salt && salt._isWordArray ? bytesToHex(salt._bytes) : strOf(salt);
      var saltEnc = salt && salt._isWordArray ? "hex" : "utf8";
      var hex = cryptoApi.pbkdf2(passStr, saltStr, {
        iterations: Number(o.iterations || 1000),
        keyLen: keyLen,
        digest: digest,
        passwordEncoding: passEnc,
        saltEncoding: saltEnc,
        outputEncoding: "hex",
      });
      return CryptoJSEnc.Hex.parse(hex);
    },
    AES: {
      encrypt: function (message, key, cfg) {
        var p = resolveCjsAesParams(key, cfg);
        var msgStr = message && message._isWordArray ? bytesToHex(message._bytes) : strOf(message);
        var inEnc = message && message._isWordArray ? "hex" : "utf8";
        var cipherHex = cryptoApi.aesEncrypt(msgStr, p.keyStr, {
          mode: p.mode,
          iv: p.ivStr,
          keyEncoding: p.keyEnc,
          ivEncoding: p.ivEnc,
          inputEncoding: inEnc,
          outputEncoding: "hex",
        });
        var ct = CryptoJSEnc.Hex.parse(cipherHex);
        return {
          ciphertext: ct,
          toString: function (fmt) {
            if (fmt === CryptoJSObj.format.Hex || fmt === CryptoJSEnc.Hex) {
              return bytesToHex(ct._bytes);
            }
            return bytesToBase64(ct._bytes, false);
          },
        };
      },
      decrypt: function (cipher, key, cfg) {
        var p = resolveCjsAesParams(key, cfg);
        var cipherStr;
        var inEnc;
        if (cipher && typeof cipher === "object" && cipher.ciphertext && cipher.ciphertext._isWordArray) {
          cipherStr = bytesToHex(cipher.ciphertext._bytes);
          inEnc = "hex";
        } else if (cipher && cipher._isWordArray) {
          cipherStr = bytesToHex(cipher._bytes);
          inEnc = "hex";
        } else {
          cipherStr = strOf(cipher);
          inEnc = cfg && (cfg.format === CryptoJSObj.format.Hex || cfg.format === CryptoJSEnc.Hex) ? "hex" : "base64";
        }
        var plainHex = cryptoApi.aesDecrypt(cipherStr, p.keyStr, {
          mode: p.mode,
          iv: p.ivStr,
          keyEncoding: p.keyEnc,
          ivEncoding: p.ivEnc,
          inputEncoding: inEnc,
          outputEncoding: "hex",
        });
        return CryptoJSEnc.Hex.parse(plainHex);
      },
    },
  };
  globalThis.CryptoJS = CryptoJSObj;

  // ---- Signature & Payload Helpers (`ctx.utils`) ----
  function utilsParseQuery(input) {
    var s = String(input == null ? "" : input);
    var qIdx = s.indexOf("?");
    if (qIdx >= 0) s = s.slice(qIdx + 1);
    var hIdx = s.indexOf("#");
    if (hIdx >= 0) s = s.slice(0, hIdx);
    var sp = new URLSearchParamsCtor(s);
    var out = {};
    sp.forEach(function (v, k) {
      if (Object.prototype.hasOwnProperty.call(out, k)) {
        if (Array.isArray(out[k])) out[k].push(v);
        else out[k] = [out[k], v];
      } else {
        out[k] = v;
      }
    });
    return out;
  }

  function utilsBuildQuery(obj, opts) {
    if (!obj || typeof obj !== "object") return "";
    var o = opts || {};
    var sort = Boolean(o.sort);
    var skipEmpty = Boolean(o.skipEmpty);
    var encode = o.encode === undefined ? true : Boolean(o.encode);
    var sep = o.separator != null ? String(o.separator) : "&";
    var excludeSet = {};
    if (Array.isArray(o.excludeKeys)) {
      for (var i = 0; i < o.excludeKeys.length; i++) {
        excludeSet[String(o.excludeKeys[i])] = true;
      }
    }
    var keys = Object.keys(obj).filter(function (k) { return !excludeSet[k]; });
    if (sort) keys.sort();
    var parts = [];
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      var rawVal = obj[k];
      var vals = Array.isArray(rawVal) ? rawVal : [rawVal];
      for (var m = 0; m < vals.length; m++) {
        var v = vals[m];
        if (v === undefined || v === null) {
          if (skipEmpty) continue;
          v = "";
        }
        var vs = String(v);
        if (skipEmpty && vs === "") continue;
        parts.push((encode ? encodeQueryAtom(k) : k) + "=" + (encode ? encodeQueryAtom(vs) : vs));
      }
    }
    return parts.join(sep);
  }

  function evalJsonPathTokens(pathStr) {
    var s = String(pathStr || "").trim();
    if (s.charAt(0) === "$") s = s.slice(1);
    var tokens = [];
    var i = 0;
    while (i < s.length) {
      if (s.slice(i, i + 2) === "..") {
        i += 2;
        if (s.charAt(i) === "*") {
          i++;
          tokens.push({ kind: "recWild" });
        } else {
          var startRec = i;
          while (i < s.length && s.charAt(i) !== "." && s.charAt(i) !== "[") i++;
          var recKey = s.slice(startRec, i);
          if (recKey) tokens.push({ kind: "recKey", key: recKey });
        }
      } else if (s.charAt(i) === ".") {
        i++;
        if (s.charAt(i) === "*") {
          i++;
          tokens.push({ kind: "wild" });
        } else {
          var start = i;
          while (i < s.length && s.charAt(i) !== "." && s.charAt(i) !== "[") i++;
          var key = s.slice(start, i);
          if (key) tokens.push({ kind: "prop", key: key });
        }
      } else if (s.charAt(i) === "[") {
        var close = s.indexOf("]", i);
        if (close < 0) break;
        var inner = s.slice(i + 1, close).trim();
        i = close + 1;
        if (inner === "*") {
          tokens.push({ kind: "wild" });
        } else if (
          (inner.charAt(0) === "'" && inner.charAt(inner.length - 1) === "'") ||
          (inner.charAt(0) === '"' && inner.charAt(inner.length - 1) === '"')
        ) {
          tokens.push({ kind: "prop", key: inner.slice(1, -1) });
        } else if (/^-?\d+$/.test(inner)) {
          tokens.push({ kind: "index", index: Number(inner) });
        } else {
          tokens.push({ kind: "prop", key: inner });
        }
      } else {
        var startPlain = i;
        while (i < s.length && s.charAt(i) !== "." && s.charAt(i) !== "[") i++;
        var plainKey = s.slice(startPlain, i);
        if (plainKey) tokens.push({ kind: "prop", key: plainKey });
      }
    }
    return tokens;
  }

  function collectRecursive(node, visitor) {
    if (node == null || typeof node !== "object") return;
    visitor(node);
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) collectRecursive(node[i], visitor);
    } else {
      var ks = Object.keys(node);
      for (var j = 0; j < ks.length; j++) collectRecursive(node[ks[j]], visitor);
    }
  }

  function utilsJsonPath(root, path) {
    var data = typeof root === "string" ? JSON.parse(root) : root;
    var tokens = evalJsonPathTokens(path);
    var cur = [data];
    for (var ti = 0; ti < tokens.length; ti++) {
      var tok = tokens[ti];
      var next = [];
      for (var ci = 0; ci < cur.length; ci++) {
        var item = cur[ci];
        if (item == null || typeof item !== "object") continue;
        if (tok.kind === "prop") {
          if (!Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, tok.key)) {
            next.push(item[tok.key]);
          }
        } else if (tok.kind === "index") {
          if (Array.isArray(item)) {
            var idx = tok.index < 0 ? item.length + tok.index : tok.index;
            if (idx >= 0 && idx < item.length) next.push(item[idx]);
          }
        } else if (tok.kind === "wild") {
          if (Array.isArray(item)) {
            for (var ai = 0; ai < item.length; ai++) next.push(item[ai]);
          } else {
            var ks = Object.keys(item);
            for (var ki = 0; ki < ks.length; ki++) next.push(item[ks[ki]]);
          }
        } else if (tok.kind === "recKey") {
          collectRecursive(item, function (sub) {
            if (!Array.isArray(sub) && Object.prototype.hasOwnProperty.call(sub, tok.key)) {
              next.push(sub[tok.key]);
            }
          });
        } else if (tok.kind === "recWild") {
          collectRecursive(item, function (sub) {
            if (Array.isArray(sub)) {
              for (var si = 0; si < sub.length; si++) next.push(sub[si]);
            } else {
              var sk = Object.keys(sub);
              for (var sj = 0; sj < sk.length; sj++) next.push(sub[sk[sj]]);
            }
          });
        }
      }
      cur = next;
    }
    return cur;
  }

  var utilsApi = {
    parseQuery: utilsParseQuery,
    buildQuery: utilsBuildQuery,
    canonicalSignString: function (params, opts) {
      var o = opts || {};
      var body = utilsBuildQuery(params, {
        sort: o.sort === undefined ? true : Boolean(o.sort),
        skipEmpty: o.skipEmpty === undefined ? true : Boolean(o.skipEmpty),
        encode: o.encode === undefined ? false : Boolean(o.encode),
        excludeKeys: Array.isArray(o.excludeKeys) ? o.excludeKeys : ["sign"],
        separator: o.separator,
      });
      return o.suffix ? body + String(o.suffix) : body;
    },
    formEncode: function (obj) {
      return utilsBuildQuery(obj, { encode: true });
    },
    formDecode: utilsParseQuery,
    jsonPath: utilsJsonPath,
    jsonPathFirst: function (root, path) {
      var matches = utilsJsonPath(root, path);
      return matches.length > 0 ? matches[0] : undefined;
    },
  };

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
        if (name && typeof name === "object") {
          var k = name.key != null ? name.key : name.name;
          if (k != null) items.push({ name: String(k), value: String(name.value == null ? "" : name.value) });
          return;
        }
        items.push({ name: String(name), value: String(value == null ? "" : value) });
      },
      upsert: function (name, value) {
        if (!mutable) return;
        if (name && typeof name === "object") {
          var k = name.key != null ? name.key : name.name;
          if (k != null) this.set(k, name.value == null ? "" : name.value);
          return;
        }
        this.set(name, value);
      },
      remove: function (name) {
        if (!mutable) return;
        var lower = String(name).toLowerCase();
        items = items.filter(function (h) { return h.name.toLowerCase() !== lower; });
      },
      each: function (fn, thisArg) {
        if (typeof fn !== "function") return;
        for (var i = 0; i < items.length; i++) {
          fn.call(thisArg, { key: items[i].name, name: items[i].name, value: items[i].value }, i);
        }
      },
      all: function () {
        return items.map(function (h) {
          return { key: h.name, name: h.name, value: h.value };
        });
      },
      count: function () {
        return items.length;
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

  function valueTypeOf(v) {
    if (v === null) return "null";
    if (Array.isArray(v)) return "array";
    return typeof v;
  }

  function makeExpect(actual, negated) {
    function check(cond, msg) {
      if (negated ? cond : !cond) throw new Error(msg);
      return api;
    }
    function isEmptyVal(v) {
      if (typeof v === "string" || Array.isArray(v)) return v.length === 0;
      if (v != null && typeof v === "object") {
        if (typeof v.size === "number") return v.size === 0;
        return Object.keys(v).length === 0;
      }
      return false;
    }
    function containsVal(target, item) {
      if (typeof target === "string") return target.indexOf(String(item)) >= 0;
      if (Array.isArray(target)) {
        for (var i = 0; i < target.length; i++) {
          if (target[i] === item || deepEqual(target[i], item)) return true;
        }
        return false;
      }
      if (target != null && typeof target === "object" && item != null && typeof item === "object") {
        var ks = Object.keys(item);
        for (var j = 0; j < ks.length; j++) {
          if (!Object.prototype.hasOwnProperty.call(target, ks[j]) || !deepEqual(target[ks[j]], item[ks[j]])) {
            return false;
          }
        }
        return true;
      }
      return false;
    }

    var api = {
      toBe: function (exp) {
        return check(actual === exp, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be " + formatArg(exp));
      },
      toEqual: function (exp) {
        return check(deepEqual(actual, exp), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to equal " + formatArg(exp));
      },
      toBeTruthy: function () {
        return check(Boolean(actual), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be truthy");
      },
      toBeFalsy: function () {
        return check(!actual, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be falsy");
      },
      toBeNull: function () {
        return check(actual === null, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be null");
      },
      toBeDefined: function () {
        return check(actual !== undefined, "Expected value" + (negated ? " not" : "") + " to be defined");
      },
      toContain: function (item) {
        return check(containsVal(actual, item), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to contain " + formatArg(item));
      },
      toHaveProperty: function (prop, val) {
        var has = actual != null && typeof actual === "object" && Object.prototype.hasOwnProperty.call(actual, prop);
        var ok = arguments.length >= 2 ? (has && deepEqual(actual[prop], val)) : has;
        return check(ok, "Expected object" + (negated ? " not" : "") + " to have property " + String(prop));
      },
      toBeGreaterThan: function (n) {
        return check(Number(actual) > Number(n), "Expected " + actual + (negated ? " not" : "") + " > " + n);
      },
      toBeLessThan: function (n) {
        return check(Number(actual) < Number(n), "Expected " + actual + (negated ? " not" : "") + " < " + n);
      },
      toBeGreaterThanOrEqual: function (n) {
        return check(Number(actual) >= Number(n), "Expected " + actual + (negated ? " not" : "") + " >= " + n);
      },
      toBeLessThanOrEqual: function (n) {
        return check(Number(actual) <= Number(n), "Expected " + actual + (negated ? " not" : "") + " <= " + n);
      },
      toMatch: function (re) {
        var r = re instanceof RegExp ? re : new RegExp(String(re));
        return check(r.test(String(actual)), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to match " + String(r));
      },
      // Chai-compatible assertions
      equal: function (exp) { return api.toBe(exp); },
      equals: function (exp) { return api.toBe(exp); },
      eq: function (exp) { return api.toBe(exp); },
      eql: function (exp) { return api.toEqual(exp); },
      eqls: function (exp) { return api.toEqual(exp); },
      a: function (typeName) {
        var actualType = valueTypeOf(actual);
        var expected = String(typeName || "").toLowerCase();
        return check(actualType === expected, "Expected " + formatArg(actual) + " (" + actualType + ")" + (negated ? " not" : "") + " to be a " + expected);
      },
      an: function (typeName) { return api.a(typeName); },
      include: function (item) { return api.toContain(item); },
      includes: function (item) { return api.toContain(item); },
      contain: function (item) { return api.toContain(item); },
      contains: function (item) { return api.toContain(item); },
      property: function (prop, val) {
        var has = actual != null && typeof actual === "object" && Object.prototype.hasOwnProperty.call(actual, prop);
        var ok = arguments.length >= 2 ? (has && deepEqual(actual[prop], val)) : has;
        check(ok, "Expected object" + (negated ? " not" : "") + " to have property " + String(prop));
        if (arguments.length === 1) return makeExpect(actual != null ? actual[prop] : undefined, negated);
        return api;
      },
      lengthOf: function (n) {
        var len = actual != null ? (typeof actual.length === "number" ? actual.length : actual.size) : undefined;
        return check(len === Number(n), "Expected length " + len + (negated ? " not" : "") + " to equal " + n);
      },
      length: function (n) { return api.lengthOf(n); },
      above: function (n) { return api.toBeGreaterThan(n); },
      gt: function (n) { return api.toBeGreaterThan(n); },
      greaterThan: function (n) { return api.toBeGreaterThan(n); },
      below: function (n) { return api.toBeLessThan(n); },
      lt: function (n) { return api.toBeLessThan(n); },
      lessThan: function (n) { return api.toBeLessThan(n); },
      least: function (n) { return api.toBeGreaterThanOrEqual(n); },
      gte: function (n) { return api.toBeGreaterThanOrEqual(n); },
      most: function (n) { return api.toBeLessThanOrEqual(n); },
      lte: function (n) { return api.toBeLessThanOrEqual(n); },
      match: function (re) { return api.toMatch(re); },
      matches: function (re) { return api.toMatch(re); },
      oneOf: function (list) {
        var ok = Array.isArray(list) && list.indexOf(actual) >= 0;
        return check(ok, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be one of " + formatArg(list));
      },
    };

    var chainWords = ["to", "be", "been", "is", "that", "which", "and", "has", "have", "with", "at", "of", "same", "but", "does", "still", "also"];
    for (var i = 0; i < chainWords.length; i++) {
      Object.defineProperty(api, chainWords[i], {
        get: function () { return api; },
      });
    }
    Object.defineProperties(api, {
      not: { get: function () { return makeExpect(actual, !negated); } },
      ok: { get: function () { return check(Boolean(actual), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be truthy"); } },
      true: { get: function () { return check(actual === true, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be true"); } },
      false: { get: function () { return check(actual === false, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be false"); } },
      null: { get: function () { return check(actual === null, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be null"); } },
      undefined: { get: function () { return check(actual === undefined, "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be undefined"); } },
      NaN: { get: function () { return check(typeof actual === "number" && isNaN(actual), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be NaN"); } },
      exist: { get: function () { return check(actual !== null && actual !== undefined, "Expected value" + (negated ? " not" : "") + " to exist"); } },
      empty: { get: function () { return check(isEmptyVal(actual), "Expected " + formatArg(actual) + (negated ? " not" : "") + " to be empty"); } },
    });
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

    function makeResponseTo(negated) {
      function rCheck(cond, msg) {
        if (negated ? cond : !cond) throw new Error(msg);
      }
      var have = {
        status: function (codeOrText) {
          var ok = typeof codeOrText === "number"
            ? respObj.status === codeOrText
            : String(respObj.statusText || "").toLowerCase().indexOf(String(codeOrText).toLowerCase()) >= 0 ||
              String(respObj.status) === String(codeOrText);
          rCheck(ok, "Expected response status " + respObj.status + (negated ? " not" : "") + " to match " + formatArg(codeOrText));
        },
        header: function (name, expectedVal) {
          var has = respHeaders.has(name);
          var ok = has;
          if (ok && arguments.length >= 2) {
            var actualHdr = String(respHeaders.get(name) || "");
            ok = expectedVal instanceof RegExp
              ? expectedVal.test(actualHdr)
              : actualHdr.toLowerCase().indexOf(String(expectedVal).toLowerCase()) >= 0;
          }
          rCheck(ok, "Expected response" + (negated ? " not" : "") + " to have header " + String(name));
        },
        jsonBody: function (pathOrExp, val) {
          var parsed;
          try {
            parsed = respObj.json();
          } catch (e) {
            rCheck(false, "Expected response body to be valid JSON: " + e.message);
            return;
          }
          if (arguments.length === 0) {
            rCheck(true, "Expected JSON body");
            return;
          }
          if (typeof pathOrExp === "string") {
            var p = pathOrExp.charAt(0) === "$" ? pathOrExp : "$." + pathOrExp;
            var hits = utilsJsonPath(parsed, p);
            var ok = hits.length > 0 && (arguments.length < 2 || deepEqual(hits[0], val));
            rCheck(ok, "Expected JSON path `" + pathOrExp + "`" + (negated ? " not" : "") + " to match");
          } else {
            rCheck(deepEqual(parsed, pathOrExp), "Expected JSON body" + (negated ? " not" : "") + " to equal " + formatArg(pathOrExp));
          }
        },
        body: function (exp) {
          var txt = respObj.text();
          var ok = arguments.length === 0 ? txt.length > 0 : (exp instanceof RegExp ? exp.test(txt) : txt.indexOf(String(exp)) >= 0);
          rCheck(ok, "Expected response body" + (negated ? " not" : "") + " to match " + formatArg(exp));
        },
      };
      var be = {};
      Object.defineProperties(be, {
        ok: { get: function () { rCheck(respObj.status >= 200 && respObj.status < 300, "Expected 2xx status, got " + respObj.status); } },
        success: { get: function () { rCheck(respObj.status >= 200 && respObj.status < 300, "Expected 2xx status, got " + respObj.status); } },
        redirection: { get: function () { rCheck(respObj.status >= 300 && respObj.status < 400, "Expected 3xx status, got " + respObj.status); } },
        clientError: { get: function () { rCheck(respObj.status >= 400 && respObj.status < 500, "Expected 4xx status, got " + respObj.status); } },
        serverError: { get: function () { rCheck(respObj.status >= 500 && respObj.status < 600, "Expected 5xx status, got " + respObj.status); } },
        error: { get: function () { rCheck(respObj.status >= 400, "Expected error status (>=400), got " + respObj.status); } },
        json: {
          get: function () {
            var isJson = false;
            try { respObj.json(); isJson = true; } catch (_) {}
            rCheck(isJson, "Expected response body" + (negated ? " not" : "") + " to be valid JSON");
          },
        },
      });
      var node = { have: have, be: be };
      Object.defineProperty(node, "not", {
        get: function () { return makeResponseTo(!negated); },
      });
      return node;
    }

    respObj.to = makeResponseTo(false);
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
    utils: utilsApi,
    request: reqObj,
    response: respObj,
    sleep: sleepFn,
    fetch: fetchFn,
    respond: respondFn,
    test: runTest,
    expect: function (v) { return makeExpect(v, false); },
  };

  var localVariables = Object.create(null);
  var pmVariablesStore = {
    get: function (k) {
      var key = String(k);
      if (Object.prototype.hasOwnProperty.call(localVariables, key)) return localVariables[key];
      var ev = envStore.get(key);
      return ev !== undefined ? ev : globalStore.get(key);
    },
    set: function (k, v) {
      localVariables[String(k)] = String(v == null ? "" : v);
    },
    unset: function (k) {
      delete localVariables[String(k)];
    },
    has: function (k) {
      var key = String(k);
      return Object.prototype.hasOwnProperty.call(localVariables, key) || envStore.has(key) || globalStore.has(key);
    },
    toObject: function () {
      var out = globalStore.toObject();
      var envObj = envStore.toObject();
      var ek = Object.keys(envObj);
      for (var i = 0; i < ek.length; i++) out[ek[i]] = envObj[ek[i]];
      var lk = Object.keys(localVariables);
      for (var j = 0; j < lk.length; j++) out[lk[j]] = localVariables[lk[j]];
      return out;
    },
    replaceIn: function (tpl) {
      return String(tpl == null ? "" : tpl).replace(/\{\{([^}]+)\}\}/g, function (m, k) {
        var val = pmVariablesStore.get(k.trim());
        return val !== undefined ? val : m;
      });
    },
  };

  var pm = {
    environment: envStore,
    collectionVariables: envStore,
    globals: globalStore,
    variables: pmVariablesStore,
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
  globalThis.fetch = fetchFn;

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
