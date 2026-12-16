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
