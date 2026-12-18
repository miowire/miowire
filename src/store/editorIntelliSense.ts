import { ApiRunner } from "miowire-native";
import type {
  EditorCompletionItem,
  EditorCompletionRequest,
  EditorDecoration,
  EditorDiagnostic,
  EditorPosition,
  EditorRange,
} from "../ui";

export type ApiScriptScope = "api-pre" | "api-post" | "capture";

export const LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES = 128 * 1024;
export const LARGE_EDITOR_HIGHLIGHT_LIMIT_BYTES = 256 * 1024;
export const MAX_LONG_LINE_WRAP_CHARS = 16 * 1024;

export interface LargeTextProfile {
  length: number;
  isLargeDiagnostics: boolean;
  isLargeHighlight: boolean;
  hasUltraLongLine: boolean;
}

export function analyzeLargeTextProfile(text: string): LargeTextProfile {
  const length = text.length;
  let hasUltraLongLine = false;
  if (length > MAX_LONG_LINE_WRAP_CHARS) {
    // O(1) multi-offset line-length probe (catches minified JSON & inline HTML <script> blobs cleanly)
    const firstNl = text.indexOf("\n");
    if (firstNl < 0 || firstNl > MAX_LONG_LINE_WRAP_CHARS) {
      hasUltraLongLine = true;
    } else {
      for (let step = 1; step <= 8; step += 1) {
        const off = Math.floor((length * step) / 9);
        const prevNl = text.lastIndexOf("\n", off);
        const nextNl = text.indexOf("\n", off);
        const lineEnd = nextNl < 0 ? length : nextNl;
        if (lineEnd - (prevNl + 1) > MAX_LONG_LINE_WRAP_CHARS) {
          hasUltraLongLine = true;
          break;
        }
      }
    }
  }
  return {
    length,
    isLargeDiagnostics: length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES,
    isLargeHighlight: length > LARGE_EDITOR_HIGHLIGHT_LIMIT_BYTES,
    hasUltraLongLine,
  };
}

export interface DynamicTemplateSpec {
  key: string;
  insertText: string;
  detail: string;
  documentation: string;
  sample: () => string;
}

export const DYNAMIC_TEMPLATE_SPECS: DynamicTemplateSpec[] = [
  { key: "$timestamp", insertText: "$timestamp", detail: "Unix 秒级时间戳", documentation: "生成当前 UTC Unix 秒级时间戳，例如 1797350000", sample: () => String(Math.floor(Date.now() / 1000)) },
  { key: "$timestampMs", insertText: "$timestampMs", detail: "Unix 毫秒时间戳", documentation: "生成当前 UTC Unix 毫秒时间戳", sample: () => String(Date.now()) },
  { key: "$isoTimestamp", insertText: "$isoTimestamp", detail: "ISO-8601 UTC 时间", documentation: "生成 YYYY-MM-DDTHH:mm:ss.sssZ 字符串", sample: () => new Date().toISOString() },
  { key: "$date", insertText: "$date", detail: "UTC 日期", documentation: "生成 YYYY-MM-DD 日期字符串", sample: () => new Date().toISOString().slice(0, 10) },
  { key: "$uuid", insertText: "$uuid", detail: "UUID v4", documentation: "生成标准 RFC 4122 随机 UUID v4", sample: () => "550e8400-e29b-41d4-a716-446655440000" },
  { key: "$guid", insertText: "$guid", detail: "UUID v4 (GUID)", documentation: "等同 $uuid，兼容 Postman 写法", sample: () => "550e8400-e29b-41d4-a716-446655440000" },
  { key: "$randomInt", insertText: "$randomInt", detail: "0..999 随机整数", documentation: "也可写成 {{randomInt(10, 999)}} 指定上下限", sample: () => "428" },
  { key: "randomInt(min, max)", insertText: "randomInt(1, 100)", detail: "指定范围随机整数", documentation: "CyberAPI 风格函数模板，返回 [min, max] 间整数", sample: () => "42" },
  { key: "$randomString", insertText: "$randomString", detail: "12 位随机字母数字", documentation: "也可写成 {{randomString(16)}} 指定长度", sample: () => "aB9kLm2XpQ7r" },
  { key: "randomString(len)", insertText: "randomString(16)", detail: "指定长度随机串", documentation: "生成 len 位大小写字母+数字随机串", sample: () => "kL9mPx2Qr7Vz8Nc4" },
  { key: "$randomHex", insertText: "$randomHex", detail: "32 位随机 Hex", documentation: "生成 16 字节 (32 Hex 字符) 随机串", sample: () => "4f9a2b1c8d3e7a05..." },
  { key: "$randomBoolean", insertText: "$randomBoolean", detail: "随机布尔值", documentation: "随机生成 true 或 false", sample: () => "true" },
  { key: "$randomEmail", insertText: "$randomEmail", detail: "随机邮箱", documentation: "生成随机测试邮箱地址", sample: () => "mio4k9a@miowire.dev" },
  { key: "$randomUserName", insertText: "$randomUserName", detail: "随机用户名", documentation: "生成英文测试用户名", sample: () => "nova_4821" },
  { key: "$randomFullName", insertText: "$randomFullName", detail: "随机英文全名", documentation: "生成测试英文姓名", sample: () => "Alice Chen" },
  { key: "$cnName", insertText: "$cnName", detail: "随机中文姓名", documentation: "生成随机常见中文姓名", sample: () => "林思远" },
  { key: "$cnPhone", insertText: "$cnPhone", detail: "随机中国手机号", documentation: "生成 11 位测试手机号（非真实号码）", sample: () => "13849201857" },
  { key: "$randomIP", insertText: "$randomIP", detail: "随机 IPv4 地址", documentation: "生成随机公网 IPv4 地址", sample: () => "104.21.48.92" },
  { key: "$randomUrl", insertText: "$randomUrl", detail: "随机测试 URL", documentation: "生成随机 HTTPS API 示例地址", sample: () => "https://api.example.com/v1/k4m9x" },
  { key: "$randomColor", insertText: "$randomColor", detail: "随机十六进制颜色", documentation: "生成 #RRGGBB 颜色值", sample: () => "#0a84ff" },
];

export function resolveDynamicPreviewValue(rawKey: string): string | null {
  const key = rawKey.trim();
  if (key === "$timestamp" || key === "timestamp()" || key === "now()") return String(Math.floor(Date.now() / 1000));
  if (key === "$timestampMs" || key === "timestampMs()" || key === "nowMs()") return String(Date.now());
  if (key === "$isoTimestamp" || key === "isoTimestamp()") return new Date().toISOString();
  if (key === "$date" || key === "date()") return new Date().toISOString().slice(0, 10);
  if (key === "$uuid" || key === "$guid" || key === "uuid()" || key === "guid()") return "<uuid-v4>";
  if (key === "$randomInt" || /^randomInt\([^)]*\)$/.test(key)) return "<randomInt>";
  if (key === "$randomString" || /^randomString\([^)]*\)$/.test(key)) return "<randomString>";
  if (key === "$randomHex" || /^randomHex\([^)]*\)$/.test(key)) return "<randomHex>";
  if (key === "$randomBoolean" || key === "boolean()") return "<true|false>";
  if (key === "$randomEmail" || key === "email()") return "<randomEmail>";
  if (key === "$randomUserName" || key === "username()") return "<username>";
  if (key === "$randomFullName" || key === "name()") return "<fullName>";
  if (key === "$cnName" || key === "cnName()") return "<中文姓名>";
  if (key === "$cnPhone" || key === "$randomPhoneNumber" || key === "cnPhone()") return "<11位手机号>";
  if (key === "$randomIP" || key === "ip()") return "<ipv4>";
  if (key === "$randomUrl" || key === "url()") return "<url>";
  if (key === "$randomColor" || key === "color()") return "<#hexColor>";
  return null;
}

// ============================================================================
// Context-Aware Completion Catalog (ctx.*, pm.*, {{var}}, string keys)
// ============================================================================

interface ApiMemberDoc {
  label: string;
  kind: EditorCompletionItem["kind"];
  detail: string;
  documentation: string;
  insertText?: string;
}

const STORE_MEMBERS: ApiMemberDoc[] = [
  { label: "get", kind: "method", detail: '(key: string) => string | undefined', documentation: "读取当前变量值（优先运行时/激活环境）。", insertText: 'get("")' },
  { label: "set", kind: "method", detail: "(key: string, value: string) => void", documentation: "写入会话级变量，不会污染静态环境模板。", insertText: 'set("", "")' },
  { label: "unset", kind: "method", detail: "(key: string) => void", documentation: "移除指定的会话变量。", insertText: 'unset("")' },
  { label: "has", kind: "method", detail: "(key: string) => boolean", documentation: "检查变量是否存在。", insertText: 'has("")' },
  { label: "toObject", kind: "method", detail: "() => Record<string, string>", documentation: "以普通 JS 对象形式导出全部变量。" },
];

const HEADER_MEMBERS_MUTABLE: ApiMemberDoc[] = [
  { label: "get", kind: "method", detail: "(name: string) => string | undefined", documentation: "大小写不敏感获取请求/响应头。", insertText: 'get("")' },
  { label: "has", kind: "method", detail: "(name: string) => boolean", documentation: "判断指定 Header 是否存在。", insertText: 'has("")' },
  { label: "set", kind: "method", detail: "(name: string, value: string) => void", documentation: "覆盖或新增 Header。", insertText: 'set("", "")' },
  { label: "add", kind: "method", detail: "(name | { key, value }, value?) => void", documentation: "追加一条可重复 Header，兼容 Postman add({ key, value })。", insertText: 'add("", "")' },
  { label: "upsert", kind: "method", detail: "(name | { key, value }, value?) => void", documentation: "兼容 Postman：覆盖或新增 Header。", insertText: 'upsert("", "")' },
  { label: "remove", kind: "method", detail: "(name: string) => void", documentation: "删除指定 Header。", insertText: 'remove("")' },
  { label: "each", kind: "method", detail: "(cb: ({ key, name, value }, idx) => void) => void", documentation: "遍历全部 Header。" },
  { label: "all", kind: "method", detail: "() => Array<{ key, name, value }>", documentation: "返回 Header 数组。" },
  { label: "count", kind: "method", detail: "() => number", documentation: "返回 Header 总数。" },
  { label: "toObject", kind: "method", detail: "() => Record<string, string>", documentation: "转换为键值对对象。" },
];

const HEADER_MEMBERS_RO: ApiMemberDoc[] = [
  { label: "get", kind: "method", detail: "(name: string) => string | undefined", documentation: "大小写不敏感读取 Header 值。", insertText: 'get("")' },
  { label: "has", kind: "method", detail: "(name: string) => boolean", documentation: "判断是否包含指定 Header。", insertText: 'has("")' },
  { label: "toObject", kind: "method", detail: "() => Record<string, string>", documentation: "转换为键值对对象。" },
];

const QUERY_MEMBERS: ApiMemberDoc[] = [
  { label: "get", kind: "method", detail: "(key: string, opts?: { raw?: boolean }) => string | undefined", documentation: "读取 URL Query 参数，默认自动 URL 解码（保留 {{...}}）。", insertText: 'get("")' },
  { label: "set", kind: "method", detail: "(key: string, value: string, opts?: { raw?: boolean }) => void", documentation: "修改或添加 Query 参数并自动写回 ctx.request.url。", insertText: 'set("", "")' },
  { label: "remove", kind: "method", detail: "(key: string, opts?: { raw?: boolean }) => void", documentation: "移除 URL Query 参数。", insertText: 'remove("")' },
  { label: "toObject", kind: "method", detail: "(opts?: { raw?: boolean }) => Record<string, string>", documentation: "解析所有 Query 参数为对象。" },
];

const REQUEST_MEMBERS: ApiMemberDoc[] = [
  { label: "method", kind: "property", detail: "string", documentation: "HTTP 方法（如 GET / POST），前置阶段可改写。" },
  { label: "url", kind: "property", detail: "string", documentation: "完整请求 URL，前置/抓包请求阶段可直接修改。" },
  { label: "body", kind: "property", detail: "string", documentation: "请求体原文字符串，前置阶段可修改。" },
  { label: "json", kind: "method", detail: "() => any", documentation: "将当前请求体解析为 JSON 对象。" },
  { label: "setJson", kind: "method", detail: "(obj: unknown) => void", documentation: "序列化为 JSON 写入 req.body，并自动补充 Content-Type: application/json。" },
  { label: "headers", kind: "property", detail: "HeadersMap", documentation: "请求头集合（get/has/set/add/remove/toObject）。" },
  { label: "query", kind: "property", detail: "QueryMap", documentation: "URL Query 参数管理（自动同步写回 request.url）。" },
  { label: "cookies", kind: "property", detail: "CookieMap", documentation: "请求 Cookie 键值读写（同步维护 Cookie 请求头）。" },
];

const RESPONSE_MEMBERS: ApiMemberDoc[] = [
  { label: "status", kind: "property", detail: "number", documentation: "HTTP 响应状态码（抓包 onResponse 可修改）。" },
  { label: "code", kind: "property", detail: "number", documentation: "HTTP 状态码别名（兼容 Postman pm.response.code）。" },
  { label: "statusText", kind: "property", detail: "string", documentation: "HTTP 状态描述（如 OK / Not Found）。" },
  { label: "durationMs", kind: "property", detail: "number", documentation: "请求总耗时（毫秒）。" },
  { label: "sizeBytes", kind: "property", detail: "number", documentation: "响应体字节大小。" },
  { label: "body", kind: "property", detail: "string", documentation: "响应体文本内容（抓包 onResponse 可重新赋值）。" },
  { label: "text", kind: "method", detail: "() => string", documentation: "返回响应体原始字符串。" },
  { label: "json", kind: "method", detail: "() => any", documentation: "解析响应 JSON（内部带缓存）。" },
  { label: "setJson", kind: "method", detail: "(obj: unknown) => void", documentation: "仅抓包 onResponse 阶段可用：覆盖响应 JSON 体。" },
  { label: "headers", kind: "property", detail: "HeadersMap", documentation: "响应头集合（抓包 onResponse 阶段可修改）。" },
  { label: "cookies", kind: "property", detail: "HeadersMap", documentation: "Set-Cookie 响应 Cookie 集合。" },
  { label: "to", kind: "property", detail: "ResponseAssertion", documentation: "Postman 风格断言：pm.response.to.have.status(200) / .to.be.ok / .to.be.json。" },
];

const CRYPTO_MEMBERS: ApiMemberDoc[] = [
  { label: "md5", kind: "method", detail: "(text: string) => string", documentation: "计算 RFC 1321 MD5 摘要（小写 Hex）。" },
  { label: "md5Base64", kind: "method", detail: "(text: string) => string", documentation: "计算 MD5 并输出 Base64。" },
  { label: "sha1", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-1 摘要（Hex）。" },
  { label: "sha1Base64", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-1 并输出 Base64。" },
  { label: "sha256", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-256 摘要（Hex）。" },
  { label: "sha256Base64", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-256 并输出 Base64。" },
  { label: "sha384", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-384 摘要（Hex）。" },
  { label: "sha384Base64", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-384 并输出 Base64。" },
  { label: "sha512", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-512 摘要（128 位 Hex）。" },
  { label: "sha512Base64", kind: "method", detail: "(text: string) => string", documentation: "计算 SHA-512 并输出 Base64。" },
  { label: "hmacMd5", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-MD5 签名（Hex）。" },
  { label: "hmacMd5Base64", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-MD5 签名（Base64）。" },
  { label: "hmacSha1", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA1 签名（Hex）。" },
  { label: "hmacSha1Base64", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA1 签名（Base64）。" },
  { label: "hmacSha256", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA256 签名（Hex）。" },
  { label: "hmacSha256Base64", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA256 签名（Base64）。" },
  { label: "hmacSha384", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA384 签名（Hex）。" },
  { label: "hmacSha384Base64", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA384 签名（Base64）。" },
  { label: "hmacSha512", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA512 签名（Hex）。" },
  { label: "hmacSha512Base64", kind: "method", detail: "(secret: string, msg: string) => string", documentation: "HMAC-SHA512 签名（Base64）。" },
  { label: "aesEncrypt", kind: "method", detail: "(plain, key, opts?: { mode?: 'cbc'|'ecb'|'gcm', iv?, aad?, outputEncoding? }) => string", documentation: "AES-128/192/256 CBC/ECB (PKCS#7) 与 AES-128/256-GCM 加密。" },
  { label: "aesDecrypt", kind: "method", detail: "(cipher, key, opts?: { mode?: 'cbc'|'ecb'|'gcm', iv?, aad?, inputEncoding? }) => string", documentation: "AES-CBC / ECB / GCM 解密。" },
  { label: "pbkdf2", kind: "method", detail: "(password, salt, opts?: { iterations?, keyLen?, digest?: 'sha256'|'sha384'|'sha512', outputEncoding? }) => string", documentation: "PBKDF2-HMAC 密钥派生（默认 SHA-256 / 10000 轮）。" },
  { label: "gzipCompress", kind: "method", detail: "(input: string, opts?: { inputEncoding?, outputEncoding? }) => string", documentation: "Gzip 压缩，默认输出标准 Base64。" },
  { label: "gzipDecompress", kind: "method", detail: "(input: string, opts?: { inputEncoding?, outputEncoding? }) => string", documentation: "Gzip 解压（上限 4MB），默认接收 Base64 输出 UTF-8。" },
  { label: "rsaSignSha256", kind: "method", detail: "(privatePem: string, msg: string, outEnc?: 'base64'|'hex') => string", documentation: "使用 PKCS#1 / PKCS#8 RSA 私钥生成 SHA-256 PKCS1v15 签名。" },
  { label: "rsaVerifySha256", kind: "method", detail: "(publicPem: string, msg: string, sig: string, inEnc?: 'base64'|'hex') => boolean", documentation: "验证 RSA-SHA256 签名。" },
  { label: "jwtDecode", kind: "method", detail: "(token: string) => { header, payload, signature }", documentation: "解码 JWT 的 header / payload 与签名分段。" },
  { label: "jwtSign", kind: "method", detail: "(payload: object, secretOrPem: string, opts?: { alg?: 'HS256'|'HS384'|'HS512'|'RS256', expiresInSec?: number }) => string", documentation: "签发 JWT Token，支持 HS256/384/512 与 RS256。" },
  { label: "jwtVerify", kind: "method", detail: "(token: string, secretOrPem: string) => { valid, expired, header, payload, error }", documentation: "校验 JWT 签名及 exp 过期时间。" },
  { label: "base64Encode", kind: "method", detail: "(text: string) => string", documentation: "标准 Base64 编码。" },
  { label: "base64Decode", kind: "method", detail: "(b64: string) => string", documentation: "标准 Base64 解码。" },
  { label: "base64UrlEncode", kind: "method", detail: "(text: string) => string", documentation: "URL-Safe 无填充 Base64 编码。" },
  { label: "base64UrlDecode", kind: "method", detail: "(b64u: string) => string", documentation: "URL-Safe Base64 解码。" },
  { label: "hexEncode", kind: "method", detail: "(text: string) => string", documentation: "UTF-8 转小写 Hex。" },
  { label: "hexDecode", kind: "method", detail: "(hex: string) => string", documentation: "Hex 转 UTF-8。" },
  { label: "urlEncode", kind: "method", detail: "(text: string) => string", documentation: "RFC 3986 Percent-Encoding。" },
  { label: "urlDecode", kind: "method", detail: "(encoded: string) => string", documentation: "URL 百分号解码。" },
  { label: "randomBytes", kind: "method", detail: "(len?: number) => string", documentation: "生成随机 len 字节 Hex 字符串。" },
  { label: "uuid", kind: "method", detail: "() => string", documentation: "生成随机 UUID v4。" },
];

const MOCK_MEMBERS: ApiMemberDoc[] = [
  { label: "uuid", kind: "method", detail: "() => string", documentation: "随机 UUID v4。" },
  { label: "timestamp", kind: "method", detail: "() => number", documentation: "Unix 秒级时间戳。" },
  { label: "timestampMs", kind: "method", detail: "() => number", documentation: "Unix 毫秒时间戳。" },
  { label: "isoTimestamp", kind: "method", detail: "() => string", documentation: "ISO-8601 UTC 字符串。" },
  { label: "date", kind: "method", detail: "() => string", documentation: "YYYY-MM-DD 日期字符串。" },
  { label: "randomInt", kind: "method", detail: "(min?: number, max?: number) => number", documentation: "指定区间随机整数。" },
  { label: "randomString", kind: "method", detail: "(len?: number) => string", documentation: "指定长度字母数字随机串。" },
  { label: "randomHex", kind: "method", detail: "(bytes?: number) => string", documentation: "随机十六进制字符串。" },
  { label: "boolean", kind: "method", detail: "() => boolean", documentation: "随机布尔值。" },
  { label: "email", kind: "method", detail: "() => string", documentation: "随机测试邮箱。" },
  { label: "username", kind: "method", detail: "() => string", documentation: "随机测试用户名。" },
  { label: "name", kind: "method", detail: "() => string", documentation: "随机英文姓名。" },
  { label: "cnName", kind: "method", detail: "() => string", documentation: "随机中文姓名。" },
  { label: "cnPhone", kind: "method", detail: "() => string", documentation: "随机 11 位中国测试手机号。" },
  { label: "ip", kind: "method", detail: "() => string", documentation: "随机 IPv4 地址。" },
  { label: "url", kind: "method", detail: "() => string", documentation: "随机示例 HTTPS URL。" },
  { label: "color", kind: "method", detail: "() => string", documentation: "随机 #RRGGBB 颜色值。" },
  { label: "pick", kind: "method", detail: "<T>(arr: T[]) => T", documentation: "从数组中随机抽取一个元素。" },
];

const EXPECT_MEMBERS: ApiMemberDoc[] = [
  { label: "toBe", kind: "method", detail: "(expected: any) => void", documentation: "严格相等断言 (===)。" },
  { label: "toEqual", kind: "method", detail: "(expected: any) => void", documentation: "对象/数组递归深度相等断言。" },
  { label: "toBeTruthy", kind: "method", detail: "() => void", documentation: "断言结果为真值。" },
  { label: "toBeFalsy", kind: "method", detail: "() => void", documentation: "断言结果为假值。" },
  { label: "toBeNull", kind: "method", detail: "() => void", documentation: "断言值为 null。" },
  { label: "toBeDefined", kind: "method", detail: "() => void", documentation: "断言值非 undefined。" },
  { label: "toContain", kind: "method", detail: "(item: any) => void", documentation: "断言字符串或数组包含指定内容。" },
  { label: "toHaveProperty", kind: "method", detail: "(prop: string, val?: any) => void", documentation: "断言对象拥有属性（可选校验属性值）。" },
  { label: "toBeGreaterThan", kind: "method", detail: "(n: number) => void", documentation: "数值大于断言 (> n)。" },
  { label: "toBeLessThan", kind: "method", detail: "(n: number) => void", documentation: "数值小于断言 (< n)。" },
  { label: "toBeGreaterThanOrEqual", kind: "method", detail: "(n: number) => void", documentation: "数值 >= n。" },
  { label: "toBeLessThanOrEqual", kind: "method", detail: "(n: number) => void", documentation: "数值 <= n。" },
  { label: "toMatch", kind: "method", detail: "(regex: RegExp | string) => void", documentation: "正则匹配断言。" },
  { label: "not", kind: "property", detail: "ExpectChain", documentation: "对后续断言取反（如 ctx.expect(x).not.toBe(0) 或 .to.not.equal(0)）。" },
  { label: "to", kind: "property", detail: "ExpectChain", documentation: "Chai 链式连接词：.to.equal / .to.eql / .to.be.ok。" },
  { label: "be", kind: "property", detail: "ExpectChain", documentation: "Chai 链式连接词：.to.be.a('object') / .to.be.above(10)。" },
  { label: "have", kind: "property", detail: "ExpectChain", documentation: "Chai 链式连接词：.to.have.property / .to.have.lengthOf。" },
  { label: "equal", kind: "method", detail: "(expected: any) => ExpectChain", documentation: "Chai 严格相等断言 (===)。" },
  { label: "eql", kind: "method", detail: "(expected: any) => ExpectChain", documentation: "Chai 递归深度相等断言。" },
  { label: "a", kind: "method", detail: "(type: string) => ExpectChain", documentation: "Chai 类型断言（'string'|'number'|'array'|'object'|'boolean'|'null'）。" },
  { label: "an", kind: "method", detail: "(type: string) => ExpectChain", documentation: "Chai 类型断言（a 的语义别名，如 .to.be.an('array')）。" },
  { label: "include", kind: "method", detail: "(item: any) => ExpectChain", documentation: "Chai 包含断言（字符串子串、数组元素、对象子集）。" },
  { label: "property", kind: "method", detail: "(prop: string, val?: any) => ExpectChain", documentation: "Chai 属性存在或属性值校验。" },
  { label: "lengthOf", kind: "method", detail: "(n: number) => ExpectChain", documentation: "Chai 长度断言（string / array / URLSearchParams）。" },
  { label: "above", kind: "method", detail: "(n: number) => ExpectChain", documentation: "Chai 大于断言 (> n)。" },
  { label: "below", kind: "method", detail: "(n: number) => ExpectChain", documentation: "Chai 小于断言 (< n)。" },
  { label: "least", kind: "method", detail: "(n: number) => ExpectChain", documentation: "Chai 大于等于断言 (>= n)。" },
  { label: "most", kind: "method", detail: "(n: number) => ExpectChain", documentation: "Chai 小于等于断言 (<= n)。" },
  { label: "match", kind: "method", detail: "(regex: RegExp | string) => ExpectChain", documentation: "Chai 正则匹配断言。" },
  { label: "oneOf", kind: "method", detail: "(list: any[]) => ExpectChain", documentation: "Chai 枚举成员断言。" },
  { label: "ok", kind: "property", detail: "ExpectChain", documentation: "Chai 真值断言（Boolean(val) === true）。" },
  { label: "true", kind: "property", detail: "ExpectChain", documentation: "Chai 布尔严格 true 断言。" },
  { label: "false", kind: "property", detail: "ExpectChain", documentation: "Chai 布尔严格 false 断言。" },
  { label: "empty", kind: "property", detail: "ExpectChain", documentation: "Chai 空集合/空字符串断言。" },
  { label: "exist", kind: "property", detail: "ExpectChain", documentation: "Chai 非 null/undefined 断言。" },
];

const UTILS_MEMBERS: ApiMemberDoc[] = [
  { label: "parseQuery", kind: "method", detail: "(queryOrUrl: string) => Record<string, string | string[]>", documentation: "解析 Query 字符串或完整 URL 的查询参数。" },
  { label: "buildQuery", kind: "method", detail: "(obj, opts?: { sort?, skipEmpty?, encode?, excludeKeys?, separator? }) => string", documentation: "按选项拼接 Query 字符串（支持排序与忽略空值）。" },
  { label: "canonicalSignString", kind: "method", detail: "(params, opts?: { excludeKeys?, suffix?, encode? }) => string", documentation: "构造签名用标准字典序拼串（默认排除 sign、忽略空值、不 URL 编码）。" },
  { label: "formEncode", kind: "method", detail: "(obj: Record<string, unknown>) => string", documentation: "序列化为 x-www-form-urlencoded 表单字符串。" },
  { label: "formDecode", kind: "method", detail: "(formStr: string) => Record<string, string | string[]>", documentation: "解析表单键值对。" },
  { label: "jsonPath", kind: "method", detail: "(objOrJson, path: string) => any[]", documentation: "执行 JSONPath 提取全部匹配值（如 $.data.items[*].id / $..token）。" },
  { label: "jsonPathFirst", kind: "method", detail: "(objOrJson, path: string) => any", documentation: "执行 JSONPath 并返回首个匹配值。" },
];

const CRYPTOJS_MEMBERS: ApiMemberDoc[] = [
  { label: "MD5", kind: "method", detail: "(msg) => WordArray", documentation: "CryptoJS MD5 摘要。" },
  { label: "SHA1", kind: "method", detail: "(msg) => WordArray", documentation: "CryptoJS SHA-1 摘要。" },
  { label: "SHA256", kind: "method", detail: "(msg) => WordArray", documentation: "CryptoJS SHA-256 摘要。" },
  { label: "SHA384", kind: "method", detail: "(msg) => WordArray", documentation: "CryptoJS SHA-384 摘要。" },
  { label: "SHA512", kind: "method", detail: "(msg) => WordArray", documentation: "CryptoJS SHA-512 摘要。" },
  { label: "HmacMD5", kind: "method", detail: "(msg, secret) => WordArray", documentation: "CryptoJS HMAC-MD5（注意参数序为 message, secret）。" },
  { label: "HmacSHA1", kind: "method", detail: "(msg, secret) => WordArray", documentation: "CryptoJS HMAC-SHA1。" },
  { label: "HmacSHA256", kind: "method", detail: "(msg, secret) => WordArray", documentation: "CryptoJS HMAC-SHA256。" },
  { label: "HmacSHA384", kind: "method", detail: "(msg, secret) => WordArray", documentation: "CryptoJS HMAC-SHA384。" },
  { label: "HmacSHA512", kind: "method", detail: "(msg, secret) => WordArray", documentation: "CryptoJS HMAC-SHA512。" },
  { label: "PBKDF2", kind: "method", detail: "(password, salt, { keySize?, iterations?, hasher? }) => WordArray", documentation: "CryptoJS PBKDF2 密钥派生。" },
  { label: "AES", kind: "module", detail: "{ encrypt, decrypt }", documentation: "CryptoJS AES-CBC / ECB 加密解密。" },
  { label: "enc", kind: "module", detail: "{ Hex, Base64, Base64url, Utf8, Latin1 }", documentation: "WordArray 编码转换器。" },
  { label: "mode", kind: "module", detail: "{ CBC, ECB }", documentation: "AES 加密模式枚举。" },
  { label: "pad", kind: "module", detail: "{ Pkcs7 }", documentation: "AES 填充模式枚举。" },
];

const CTX_MEMBERS: ApiMemberDoc[] = [
  { label: "request", kind: "property", detail: "ScriptRequest", documentation: "当前请求对象（method / url / body / headers / query / cookies / json）。" },
  { label: "response", kind: "property", detail: "ScriptResponse | null", documentation: "响应对象（后置断言与抓包 onResponse 阶段可用）。" },
  { label: "env", kind: "property", detail: "VarStore", documentation: "当前环境变量读写（set 会安全写入运行时变量）。" },
  { label: "globals", kind: "property", detail: "VarStore", documentation: "全局变量读写。" },
  { label: "crypto", kind: "module", detail: "CryptoApi", documentation: "完整哈希 / HMAC / PBKDF2 / Gzip / AES-CBC/ECB/GCM / RSA / JWT / 编码能力。" },
  { label: "mock", kind: "module", detail: "MockApi", documentation: "动态测试数据生成（uuid / cnPhone / email / randomInt 等）。" },
  { label: "utils", kind: "module", detail: "UtilsApi", documentation: "接口签名排序拼串、表单编解码与 JSONPath 提取工具。" },
  { label: "fetch", kind: "function", detail: "(urlOrInit, init?) => Promise<Response>", documentation: "异步发起 HTTP/HTTPS 子请求（走当前抓包代理链与 TLS 配置）。" },
  { label: "sleep", kind: "function", detail: "(ms: number) => Promise<void>", documentation: "异步暂停指定毫秒数。" },
  { label: "respond", kind: "function", detail: "({ status, headers, body | json }) => void", documentation: "仅抓包请求阶段可用：短路本地直接返回 Mock 响应。" },
  { label: "test", kind: "function", detail: "(name: string, fn: () => void | Promise<void>) => void", documentation: "注册一条测试断言（支持 async 异步测试）。" },
  { label: "expect", kind: "function", detail: "(actual: any) => ExpectChain", documentation: "构造链式断言校验器。" },
  { label: "phase", kind: "property", detail: '"pre" | "post" | "capture_request" | "capture_response"', documentation: "当前脚本执行阶段。" },
];

const PM_MEMBERS: ApiMemberDoc[] = [
  { label: "environment", kind: "property", detail: "VarStore", documentation: "当前环境变量读写（等价 ctx.env）。" },
  { label: "collectionVariables", kind: "property", detail: "VarStore", documentation: "兼容 Postman 集合变量读写。" },
  { label: "globals", kind: "property", detail: "VarStore", documentation: "全局变量读写（等价 ctx.globals）。" },
  { label: "variables", kind: "property", detail: "VarStore + { replaceIn }", documentation: "支持 get / set / unset / has / toObject / replaceIn。" },
  { label: "request", kind: "property", detail: "ScriptRequest", documentation: "等价 ctx.request。" },
  { label: "response", kind: "property", detail: "ScriptResponse | null", documentation: "等价 ctx.response。" },
  { label: "sendRequest", kind: "function", detail: "(reqOrUrl, cb?: (err, res) => void) => Promise<Response>", documentation: "兼容 Postman 回调与 async/await 的子请求发送。" },
  { label: "test", kind: "function", detail: "(name: string, fn: () => void | Promise<void>) => void", documentation: "注册断言。" },
  { label: "expect", kind: "function", detail: "(actual: any) => ExpectChain", documentation: "链式断言。" },
];

function toCompletionItems(docs: ApiMemberDoc[]): EditorCompletionItem[] {
  return docs.map((d, i) => ({
    label: d.label,
    kind: d.kind,
    detail: d.detail,
    documentation: d.documentation,
    insertText: d.insertText ?? d.label,
    sortText: String(i).padStart(3, "0"),
  }));
}

export interface BuildCompletionContext {
  text: string;
  request: EditorCompletionRequest;
  language: string;
  scriptScope?: ApiScriptScope;
  enableTemplateVars?: boolean;
  envMap: Record<string, string>;
  globalsMap: Record<string, string>;
  secretKeys: Set<string>;
}

export function buildEditorCompletions(ctxInput: BuildCompletionContext): EditorCompletionItem[] {
  const { text, request, language, scriptScope, enableTemplateVars, envMap, globalsMap, secretKeys } = ctxInput;
  const offset = request.offset;
  const before = text.slice(0, offset);
  const after = text.slice(offset);

  // 1. `{{...}}` Template Variable + Dynamic Mock Completion (JSON / Raw / Markdown / JS strings)
  const tplAllowed = enableTemplateVars || language === "json" || language === "text";
  if (tplAllowed) {
    const lastOpen = before.lastIndexOf("{{");
    const lastClose = before.lastIndexOf("}}");
    if (lastOpen >= 0 && lastOpen > lastClose) {
      const partial = before.slice(lastOpen + 2).trimStart();
      const hasClosingBraces = after.startsWith("}}");
      const hasSingleBrace = !hasClosingBraces && after.startsWith("}");
      const suffix = hasClosingBraces ? "" : hasSingleBrace ? "}" : "}}";
      const replaceStart = lastOpen + 2;

      const items: EditorCompletionItem[] = [];
      const seen = new Set<string>();
      const pushVar = (key: string, val: string, source: string, orderPrefix: string) => {
        if (seen.has(key)) return;
        seen.add(key);
        const masked = secretKeys.has(key) ? "••••••" : val;
        items.push({
          label: key,
          kind: "variable",
          detail: `${source}: ${masked || "(empty)"}`,
          documentation: `引用${source}变量 {{${key}}}\n当前值: ${masked || "(空)"}`,
          insertText: `${key}${suffix}`,
          sortText: `${orderPrefix}_${key}`,
          range: {
            start: { line: request.position.line, column: Math.max(0, request.position.column - (offset - replaceStart)) },
            end: request.position,
          },
        });
      };

      for (const [k, v] of Object.entries(envMap)) {
        pushVar(k, v, "当前环境", "0");
      }
      for (const [k, v] of Object.entries(globalsMap)) {
        pushVar(k, v, "全局变量", "1");
      }
      for (const spec of DYNAMIC_TEMPLATE_SPECS) {
        if (seen.has(spec.key)) continue;
        seen.add(spec.key);
        items.push({
          label: spec.key,
          kind: "function",
          detail: spec.detail,
          documentation: `${spec.documentation}\n示例输出: ${spec.sample()}`,
          insertText: `${spec.insertText}${suffix}`,
          sortText: `2_${spec.key}`,
          range: {
            start: { line: request.position.line, column: Math.max(0, request.position.column - (offset - replaceStart)) },
            end: request.position,
          },
        });
      }

      if (!partial) return items;
      const q = partial.toLowerCase();
      return items.filter((it) => it.label.toLowerCase().includes(q));
    }
  }

  if (language !== "javascript" && language !== "typescript") {
    return [];
  }

  // 2. Variable key completion inside `ctx.env.get("...` / `ctx.globals.set("...` / `pm.environment.get("...`
  const keyMatch = before.match(/(?:ctx\.env|ctx\.globals|pm\.environment|pm\.globals|pm\.variables)\.(?:get|set|unset|has)\(\s*["']([^"']*)$/);
  if (keyMatch) {
    const isGlobal = before.includes("globals.");
    const map = isGlobal ? globalsMap : envMap;
    return Object.entries(map).map(([k, v]) => ({
      label: k,
      kind: "variable",
      detail: secretKeys.has(k) ? "••••••" : v,
      documentation: `${isGlobal ? "全局" : "环境"}变量 \`${k}\``,
      insertText: k,
    }));
  }

  // 3. Dot-chain IntelliSense (`ctx.crypto.`, `ctx.request.`, etc.)
  const chainMatch = before.match(/([A-Za-z_$][\w$]*(?:\([^)]*\))?(?:\.[A-Za-z_$][\w$]*)*)\.\s*([A-Za-z_$][\w$]*)?$/);
  if (chainMatch) {
    const rootExpr = chainMatch[1]!.replace(/\s+/g, "");
    let list: ApiMemberDoc[] = [];

    if (rootExpr === "ctx") list = CTX_MEMBERS;
    else if (rootExpr === "pm") list = PM_MEMBERS;
    else if (rootExpr === "ctx.crypto") list = CRYPTO_MEMBERS;
    else if (rootExpr === "ctx.mock") list = MOCK_MEMBERS;
    else if (rootExpr === "ctx.utils") list = UTILS_MEMBERS;
    else if (rootExpr === "CryptoJS") list = CRYPTOJS_MEMBERS;
    else if (
      rootExpr === "ctx.env" ||
      rootExpr === "ctx.globals" ||
      rootExpr === "pm.environment" ||
      rootExpr === "pm.collectionVariables" ||
      rootExpr === "pm.globals" ||
      rootExpr === "pm.variables"
    ) {
      list = STORE_MEMBERS;
    } else if (rootExpr === "ctx.request" || rootExpr === "pm.request") {
      list = REQUEST_MEMBERS;
    } else if (rootExpr === "ctx.response" || rootExpr === "pm.response") {
      list = RESPONSE_MEMBERS;
    } else if (rootExpr === "pm.response.to" || rootExpr === "ctx.response.to") {
      list = [
        { label: "have", kind: "property", detail: "{ status, header, jsonBody, body }", documentation: "响应状态码 / 响应头 / JSONPath 断言。" },
        { label: "be", kind: "property", detail: "{ ok, success, error, clientError, serverError, json }", documentation: "响应状态分类与 JSON 类型断言。" },
        { label: "not", kind: "property", detail: "ResponseAssertion", documentation: "对后续响应断言取反。" },
      ];
    } else if (rootExpr.endsWith("response.to.have") || rootExpr.endsWith("response.to.not.have")) {
      list = [
        { label: "status", kind: "method", detail: "(code: number | string) => void", documentation: "断言 HTTP 状态码。" },
        { label: "header", kind: "method", detail: "(name: string, val?: string | RegExp) => void", documentation: "断言包含指定响应头。" },
        { label: "jsonBody", kind: "method", detail: "(pathOrObj?, val?) => void", documentation: "断言响应 JSON 结构或字段值。" },
        { label: "body", kind: "method", detail: "(textOrRe?) => void", documentation: "断言响应体包含文本或正则匹配。" },
      ];
    } else if (rootExpr.endsWith("response.to.be") || rootExpr.endsWith("response.to.not.be")) {
      list = [
        { label: "ok", kind: "property", detail: "boolean assertion", documentation: "断言响应为 2xx 成功状态。" },
        { label: "success", kind: "property", detail: "boolean assertion", documentation: "断言响应为 2xx 成功状态。" },
        { label: "json", kind: "property", detail: "boolean assertion", documentation: "断言响应体为合法 JSON。" },
        { label: "clientError", kind: "property", detail: "boolean assertion", documentation: "断言响应为 4xx 状态。" },
        { label: "serverError", kind: "property", detail: "boolean assertion", documentation: "断言响应为 5xx 状态。" },
        { label: "error", kind: "property", detail: "boolean assertion", documentation: "断言响应为 >=400 错误状态。" },
      ];
    } else if (rootExpr.endsWith(".headers")) {
      list = rootExpr.includes("request") || scriptScope === "capture" ? HEADER_MEMBERS_MUTABLE : HEADER_MEMBERS_RO;
    } else if (rootExpr.endsWith(".query")) {
      list = QUERY_MEMBERS;
    } else if (rootExpr.endsWith(".cookies")) {
      list = STORE_MEMBERS.slice(0, 4);
    } else if (
      rootExpr.startsWith("ctx.expect(") ||
      rootExpr.startsWith("pm.expect(") ||
      rootExpr.endsWith(".not") ||
      rootExpr.endsWith(".to") ||
      rootExpr.endsWith(".be") ||
      rootExpr.endsWith(".have")
    ) {
      list = EXPECT_MEMBERS;
    } else if (rootExpr === "console") {
      list = [
        { label: "log", kind: "method", detail: "(...args) => void", documentation: "输出普通日志到控制台。" },
        { label: "info", kind: "method", detail: "(...args) => void", documentation: "输出信息日志。" },
        { label: "warn", kind: "method", detail: "(...args) => void", documentation: "输出警告日志。" },
        { label: "error", kind: "method", detail: "(...args) => void", documentation: "输出错误日志。" },
      ];
    }

    if (list.length > 0) {
      return toCompletionItems(list);
    }
  }

  // 4. Top-level globals & ready-to-use snippets
  const topItems: EditorCompletionItem[] = [
    { label: "ctx", kind: "variable", detail: "MioWire Script Context", documentation: "MioWire 统一脚本上下文对象" },
    { label: "pm", kind: "variable", detail: "Postman Compatibility Object", documentation: "Postman 兼容对象（pm.environment / pm.sendRequest / pm.test）" },
    { label: "ctx.crypto", kind: "module", detail: "AES / RSA / JWT / HMAC / PBKDF2 / Gzip", documentation: "内置硬件加速加密、摘要与压缩模块" },
    { label: "ctx.mock", kind: "module", detail: "Dynamic Mock Generators", documentation: "动态生成 UUID、手机号、随机整数、姓名、邮箱" },
    { label: "ctx.utils", kind: "module", detail: "Sign / Query / JSONPath Helpers", documentation: "签名拼串、表单编解码与 JSONPath 提取工具" },
    { label: "CryptoJS", kind: "module", detail: "Postman CryptoJS Compat", documentation: "无缝兼容 Postman CryptoJS（AES / HmacSHA256 / MD5 / PBKDF2 / enc）" },
    { label: "URL", kind: "function", detail: "new URL(input, base?)", documentation: "WHATWG 标准 URL 解析与实时双向同步 searchParams" },
    { label: "URLSearchParams", kind: "function", detail: "new URLSearchParams(init?)", documentation: "标准 URL Query 参数集合（get/getAll/set/append/sort/toString）" },
    { label: "TextEncoder", kind: "function", detail: "new TextEncoder()", documentation: "UTF-8 字符串转 Uint8Array 编码器" },
    { label: "TextDecoder", kind: "function", detail: "new TextDecoder()", documentation: "Uint8Array 转 UTF-8 字符串解码器" },
    { label: "fetch", kind: "function", detail: "async (urlOrInit, init?) => Promise<Response>", documentation: "全局异步 HTTP/HTTPS 子请求（等价 ctx.fetch）" },
    { label: "ctx.fetch", kind: "function", detail: "async HTTP Sub-Request", documentation: "在前置/后置/抓包脚本中异步发起 HTTP/HTTPS 子请求", insertText: 'const res = await ctx.fetch("https://httpbin.org/get");\nconst data = res.json();' },
    { label: "ctx.sleep", kind: "function", detail: "(ms: number) => Promise<void>", documentation: "异步等待指定毫秒", insertText: "await ctx.sleep(100);" },
    { label: "ctx.test", kind: "snippet", detail: "响应断言模板", documentation: "编写断言检查状态码或返回字段", insertText: 'ctx.test("状态码为 200", () => {\n  ctx.expect(ctx.response.status).toBe(200);\n});' },
    { label: "console.log", kind: "method", detail: "打印控制台日志", documentation: "输出日志到接口响应台 / 抓包流详情", insertText: 'console.log();' },
  ];

  if (scriptScope === "capture") {
    topItems.unshift(
      { label: "onRequest(ctx)", kind: "snippet", detail: "抓包请求拦截钩子", documentation: "命中流量发往上游前修改 Method/URL/Header/Body 或 ctx.respond Mock", insertText: 'async function onRequest(ctx) {\n  ctx.request.headers.set("X-MioWire", "1");\n}' },
      { label: "onResponse(ctx)", kind: "snippet", detail: "抓包响应改写钩子", documentation: "收到上游响应后修改 Status/Headers/JSON Body", insertText: 'async function onResponse(ctx) {\n  const data = ctx.response.json();\n  ctx.response.setJson(data);\n}' },
      { label: "ctx.respond", kind: "snippet", detail: "本地 Mock 短路响应", documentation: "直接返回自定义 JSON 响应，不连接真实服务器", insertText: 'ctx.respond({\n  status: 200,\n  json: { ok: true, mocked: true }\n});' },
    );
  }
  return topItems;
}

// ============================================================================
// Offset <-> UTF-16 Line/Column Helpers
// ============================================================================

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

export function offsetToEditorPos(text: string, offset: number, lineStarts?: number[]): EditorPosition {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const starts = lineStarts ?? computeLineStarts(text);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= clamped) lo = mid + 1;
    else hi = mid - 1;
  }
  const line = Math.max(0, hi);
  return { line, column: clamped - starts[line]! };
}

function positionOfRange(text: string, startOff: number, endOff: number, lineStarts?: number[]): EditorRange {
  const starts = lineStarts ?? computeLineStarts(text);
  return {
    start: offsetToEditorPos(text, startOff, starts),
    end: offsetToEditorPos(text, Math.max(startOff, endOff), starts),
  };
}

// ============================================================================
// Semantic Decorations & Diagnostics (JSON + {{var}} + QuickJS Compile Check)
// ============================================================================

export function computeTemplateDecorations(
  text: string,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
): EditorDecoration[] {
  if (text.length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES || !text.includes("{{")) return [];
  const starts = computeLineStarts(text);
  const out: EditorDecoration[] = [];
  const re = /\{\{([^}\r\n]+)\}\}/g;
  let m: RegExpExecArray | null = null;
  while ((m = re.exec(text)) !== null) {
    const key = m[1]!.trim();
    if (!key) continue;
    const range = positionOfRange(text, m.index, m.index + m[0].length, starts);
    const inEnv = Object.prototype.hasOwnProperty.call(envMap, key) || Object.prototype.hasOwnProperty.call(globalsMap, key);
    const isDynamic = resolveDynamicPreviewValue(key) !== null;
    if (inEnv) {
      out.push({
        range,
        class: "bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 text-[#007AFF] dark:text-[#64D2FF] rounded-[3px] font-medium",
      });
    } else if (isDynamic) {
      out.push({
        range,
        class: "bg-[#AF52DE]/12 dark:bg-[#BF5AF2]/20 text-[#9B30D9] dark:text-[#DA8FFF] rounded-[3px] font-medium",
      });
    } else {
      out.push({
        range,
        class: "bg-[#FF9500]/14 dark:bg-[#FF9F0A]/22 text-[#C96400] dark:text-[#FF9F0A] rounded-[3px] font-medium",
      });
    }
    if (out.length >= 250) break;
  }
  return out;
}

export function computeTemplateVarDiagnostics(
  text: string,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
): EditorDiagnostic[] {
  if (text.length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES || !text.includes("{{")) return [];
  const starts = computeLineStarts(text);
  const out: EditorDiagnostic[] = [];
  const re = /\{\{([^}\r\n]+)\}\}/g;
  let m: RegExpExecArray | null = null;
  while ((m = re.exec(text)) !== null) {
    const key = m[1]!.trim();
    if (!key) continue;
    const defined =
      Object.prototype.hasOwnProperty.call(envMap, key) ||
      Object.prototype.hasOwnProperty.call(globalsMap, key) ||
      resolveDynamicPreviewValue(key) !== null;
    if (!defined) {
      out.push({
        range: positionOfRange(text, m.index, m.index + m[0].length, starts),
        severity: "warning",
        source: "Env",
        message: `未定义模板变量 "{{${key}}}"（可在环境变量或前置脚本 ctx.env.set 中设置）`,
      });
    }
    if (out.length >= 40) break;
  }
  return out;
}

/**
 * Strips `//` & `/* *\/` comments preserving exact character positions (replacing with spaces)
 * and substitutes unquoted `{{var}}` expressions with fixed-length valid JSON number tokens (`0`..),
 * so `JSON.parse` errors map to exact 0-based line/column positions in the original editor text.
 */
function blankPreservingNewlines(raw: string, start: number, end: number): string {
  let out = "";
  let chunkStart = start;
  for (let i = start; i < end; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 10 || code === 13) {
      if (i > chunkStart) out += " ".repeat(i - chunkStart);
      out += raw[i]!;
      chunkStart = i + 1;
    }
  }
  if (end > chunkStart) out += " ".repeat(end - chunkStart);
  return out;
}

export function sanitizeJsonPreserveOffsets(raw: string): string {
  const n = raw.length;
  if (n === 0) return raw;
  const edits: Array<{ start: number; end: number; text: string }> = [];
  let inString = false;
  let escaped = false;
  let pendingComma = -1;

  for (let i = 0; i < n; i += 1) {
    const code = raw.charCodeAt(i);
    const next = i + 1 < n ? raw.charCodeAt(i + 1) : 0;

    if (inString) {
      if (escaped) escaped = false;
      else if (code === 92 /* \ */) escaped = true;
      else if (code === 34 /* " */) inString = false;
      continue;
    }

    if (code === 34 /* " */) {
      inString = true;
      pendingComma = -1;
      continue;
    }

    if (code === 47 /* / */ && next === 47 /* / */) {
      const start = i;
      i += 2;
      while (i < n && raw.charCodeAt(i) !== 10 /* \n */) i += 1;
      edits.push({ start, end: i, text: blankPreservingNewlines(raw, start, i) });
      continue;
    }

    if (code === 47 /* / */ && next === 42 /* * */) {
      const start = i;
      i += 2;
      while (i < n) {
        if (raw.charCodeAt(i) === 42 /* * */ && i + 1 < n && raw.charCodeAt(i + 1) === 47 /* / */) {
          i += 2;
          break;
        }
        i += 1;
      }
      edits.push({ start, end: i, text: blankPreservingNewlines(raw, start, i) });
      i -= 1;
      continue;
    }

    if (code === 123 /* { */ && next === 123 /* { */) {
      const close = raw.indexOf("}}", i + 2);
      if (close >= 0) {
        pendingComma = -1;
        const end = close + 2;
        edits.push({ start: i, end, text: `1${blankPreservingNewlines(raw, i + 1, end)}` });
        i = end - 1;
        continue;
      }
    }

    if (code === 44 /* , */) {
      pendingComma = i;
      continue;
    }

    if (code === 32 || code === 9 || code === 10 || code === 13) {
      continue;
    }

    if ((code === 125 /* } */ || code === 93 /* ] */) && pendingComma >= 0) {
      edits.push({ start: pendingComma, end: pendingComma + 1, text: " " });
      pendingComma = -1;
      continue;
    }

    pendingComma = -1;
  }

  if (edits.length === 0) return raw;
  edits.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start > cursor) parts.push(raw.slice(cursor, edit.start));
    parts.push(edit.text);
    cursor = edit.end;
  }
  if (cursor < n) parts.push(raw.slice(cursor));
  return parts.join("");
}

function findFirstJsonError(sanitized: string): { offset: number; message: string } | null {
  const n = sanitized.length;
  let i = 0;
  const skipWs = () => {
    while (i < n && (sanitized[i] === " " || sanitized[i] === "\t" || sanitized[i] === "\n" || sanitized[i] === "\r")) {
      i += 1;
    }
  };

  const parseValue = (): string | null => {
    skipWs();
    if (i >= n) return "此处意外结束，缺少 JSON 值";
    const ch = sanitized[i]!;
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"') return parseString();
    if (ch === "t") {
      if (sanitized.slice(i, i + 4) === "true") {
        i += 4;
        return null;
      }
      return `无效字面量（预期 true）`;
    }
    if (ch === "f") {
      if (sanitized.slice(i, i + 5) === "false") {
        i += 5;
        return null;
      }
      return `无效字面量（预期 false）`;
    }
    if (ch === "n") {
      if (sanitized.slice(i, i + 4) === "null") {
        i += 4;
        return null;
      }
      return `无效字面量（预期 null）`;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const m = sanitized.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (!m) return "数字格式无效";
      i += m[0].length;
      return null;
    }
    return `意外字符 '${ch}'，此处应为 JSON 值`;
  };

  const parseString = (): string | null => {
    i += 1; // skip opening quote
    while (i < n) {
      const ch = sanitized[i]!;
      if (ch === '"') {
        i += 1;
        return null;
      }
      if (ch === "\n" || ch === "\r") {
        return "字符串缺少闭合引号 '\"'";
      }
      if (ch === "\\") {
        i += 1;
        if (i >= n) return "字符串转义未结束";
        const esc = sanitized[i]!;
        if (esc === "u") {
          const hex = sanitized.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return "Unicode 转义 \\uXXXX 格式无效";
          i += 5;
          continue;
        }
        if (!'"\\/bfnrt'.includes(esc)) return `无效转义字符 \\${esc}`;
      }
      i += 1;
    }
    return "字符串缺少闭合引号 '\"'";
  };

  const parseObject = (): string | null => {
    i += 1; // skip {
    skipWs();
    if (sanitized[i] === "}") {
      i += 1;
      return null;
    }
    while (i < n) {
      skipWs();
      if (sanitized[i] !== '"') {
        return "JSON 对象属性名必须使用双引号 \"...\" 包裹";
      }
      const keyErr = parseString();
      if (keyErr) return keyErr;
      skipWs();
      if (sanitized[i] !== ":") {
        return "属性名后缺少冒号 ':'";
      }
      i += 1;
      const valErr = parseValue();
      if (valErr) return valErr;
      skipWs();
      if (sanitized[i] === ",") {
        i += 1;
        continue;
      }
      if (sanitized[i] === "}") {
        i += 1;
        return null;
      }
      return "对象字段后缺少逗号 ',' 或闭合大括号 '}'";
    }
    return "JSON 对象缺少闭合大括号 '}'";
  };

  const parseArray = (): string | null => {
    i += 1; // skip [
    skipWs();
    if (sanitized[i] === "]") {
      i += 1;
      return null;
    }
    while (i < n) {
      const valErr = parseValue();
      if (valErr) return valErr;
      skipWs();
      if (sanitized[i] === ",") {
        i += 1;
        continue;
      }
      if (sanitized[i] === "]") {
        i += 1;
        return null;
      }
      return "数组元素后缺少逗号 ',' 或闭合中括号 ']'";
    }
    return "JSON 数组缺少闭合中括号 ']'";
  };

  const rootErr = parseValue();
  if (rootErr) return { offset: Math.min(i, Math.max(0, n - 1)), message: rootErr };
  skipWs();
  if (i < n) return { offset: i, message: `JSON 结束后存在多余字符 '${sanitized[i]}'` };
  return null;
}

export function computeJsonTemplateDiagnostics(
  raw: string,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
): EditorDiagnostic[] {
  if (raw.length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES || !raw.trim()) return [];
  const hasTemplates = raw.includes("{{");
  const hasComments = raw.includes("//") || raw.includes("/*");
  if (!hasTemplates && !hasComments) {
    try {
      JSON.parse(raw);
      return [];
    } catch {
      // Fall through to exact offset diagnostic
    }
  }

  const out: EditorDiagnostic[] = hasTemplates ? [...computeTemplateVarDiagnostics(raw, envMap, globalsMap)] : [];
  const sanitized = sanitizeJsonPreserveOffsets(raw);
  const err = findFirstJsonError(sanitized);
  if (err) {
    const starts = computeLineStarts(raw);
    const pos = offsetToEditorPos(raw, err.offset, starts);
    const lineEndOff = raw.indexOf("\n", err.offset);
    const endCol =
      lineEndOff >= 0
        ? Math.max(pos.column + 1, lineEndOff - starts[pos.line]!)
        : Math.max(pos.column + 1, raw.length - starts[pos.line]!);
    out.unshift({
      range: { start: pos, end: { line: pos.line, column: Math.min(pos.column + 1, endCol) } },
      severity: "error",
      source: "JSON",
      message: err.message,
    });
  }
  return out;
}

export function computeJsSyntaxDiagnostics(script: string): EditorDiagnostic[] {
  if (script.length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES || !script.trim()) return [];
  try {
    const diag = ApiRunner.validateScript(script);
    if (!diag) return [];
    const lines = script.split("\n");
    const lineIdx = Math.max(0, Math.min(lines.length - 1, diag.line));
    const lineText = lines[lineIdx] ?? "";
    const col = Math.max(0, Math.min(lineText.length, diag.column));
    const endCol = Math.min(lineText.length, Math.max(col + 1, col + 2));
    return [
      {
        range: {
          start: { line: lineIdx, column: col },
          end: { line: lineIdx, column: endCol },
        },
        severity: "error",
        source: "QuickJS",
        message: diag.message,
      },
    ];
  } catch {
    // Headless / test fallback when native binary isn't loaded
    try {
      new Function(`return (async function () {\n${script}\n});`);
      return [];
    } catch (e) {
      return [
        {
          range: { start: { line: 0, column: 0 }, end: { line: 0, column: 1 } },
          severity: "error",
          source: "JS",
          message: e instanceof Error ? e.message : String(e),
        },
      ];
    }
  }
}

// ============================================================================
// Hover Card Resolver (Diagnostics + {{var}} Live Preview + API Docs)
// ============================================================================

export interface EditorHoverCardModel {
  title: string;
  badge: string;
  badgeTone: "primary" | "success" | "warning" | "destructive" | "neutral";
  value?: string;
  description: string;
  range: EditorRange;
}

const API_HOVER_DOCS: Record<string, { sig: string; desc: string }> = {
  fetch: { sig: "ctx.fetch(urlOrInit, init?) => Promise<Response>", desc: "在沙箱内发起异步 HTTP/HTTPS 子请求（如前置获取登录 Token），支持 .json() / .text() 与 Headers。" },
  sendRequest: { sig: "pm.sendRequest(reqOrUrl, cb?) => Promise<Response>", desc: "兼容 Postman 的异步子请求 API，同时支持 callback(err, res) 与 await 写法。" },
  sleep: { sig: "ctx.sleep(ms: number) => Promise<void>", desc: "异步暂停指定毫秒数（受脚本总超时保护）。" },
  respond: { sig: "ctx.respond({ status, headers?, body? | json? })", desc: "仅抓包请求阶段可用：短路本地直接返回自定义 Mock 响应。" },
  hmacSha256: { sig: "ctx.crypto.hmacSha256(secret, msg) => hex", desc: "使用 HMAC-SHA256 对消息签名并返回小写十六进制字符串。" },
  hmacSha512: { sig: "ctx.crypto.hmacSha512(secret, msg) => hex", desc: "HMAC-SHA512 签名（128 位 Hex）。" },
  aesEncrypt: { sig: "ctx.crypto.aesEncrypt(plain, key, { mode, iv, aad })", desc: "支持 AES-128/192/256-CBC (PKCS#7) 与 AES-128/256-GCM 认证加密。" },
  aesDecrypt: { sig: "ctx.crypto.aesDecrypt(cipher, key, { mode, iv, aad })", desc: "解密 AES-CBC 或 AES-GCM 密文。" },
  rsaSignSha256: { sig: "ctx.crypto.rsaSignSha256(privPem, msg, outEnc?)", desc: "使用 RSA 私钥进行 SHA256-PKCS1v15 签名。" },
  rsaVerifySha256: { sig: "ctx.crypto.rsaVerifySha256(pubPem, msg, sig, inEnc?)", desc: "验证 RSA-SHA256 签名。" },
  jwtSign: { sig: "ctx.crypto.jwtSign(payload, secretOrPem, { alg, expiresInSec })", desc: "签发 JWT（支持 HS256/HS384/HS512/RS256）。" },
  jwtVerify: { sig: "ctx.crypto.jwtVerify(token, secretOrPem)", desc: "校验 JWT 签名并检查 exp 过期时间。" },
  jwtDecode: { sig: "ctx.crypto.jwtDecode(token)", desc: "解码 JWT 的 header 与 payload。" },
  setJson: { sig: ".setJson(obj: unknown) => void", desc: "序列化 JSON 对象写入报文体，并自动补全 Content-Type: application/json。" },
  expect: { sig: "ctx.expect(actual) / pm.expect(actual)", desc: "同时支持 Jest (.toBe / .toEqual) 与 Chai 链式断言 (.to.equal / .to.be.a / .to.have.property / .to.not)。" },
  sha384: { sig: "ctx.crypto.sha384(text) => hex", desc: "计算 SHA-384 摘要（96 位小写十六进制字符串）。" },
  pbkdf2: { sig: "ctx.crypto.pbkdf2(password, salt, { iterations, keyLen, digest })", desc: "使用 PBKDF2-HMAC-SHA256/384/512 派生密钥。" },
  gzipCompress: { sig: "ctx.crypto.gzipCompress(text, opts?)", desc: "将字符串或二进制做 Gzip 压缩，默认返回 Base64。" },
  gzipDecompress: { sig: "ctx.crypto.gzipDecompress(b64, opts?)", desc: "将 Gzip 压缩数据解压还原（4MB 安全上限）。" },
  CryptoJS: { sig: "CryptoJS.{AES, MD5, SHA256, HmacSHA256, PBKDF2, enc, mode, pad}", desc: "兼容 Postman 标准 CryptoJS API，底层直接由 Rust 原生加密加速执行。" },
  URL: { sig: "new URL(input, base?)", desc: "Web 标准 URL 对象，支持 origin/pathname/searchParams 读写联动。" },
  URLSearchParams: { sig: "new URLSearchParams(init?)", desc: "Web 标准 Query 键值管理（支持多值 getAll / sort / 迭代器）。" },
  TextEncoder: { sig: "new TextEncoder().encode(str)", desc: "将 UTF-16 字符串无损编码为 UTF-8 Uint8Array。" },
  TextDecoder: { sig: "new TextDecoder().decode(bytes)", desc: "将 Uint8Array / ArrayBuffer 解码为 UTF-8 字符串。" },
  buildQuery: { sig: "ctx.utils.buildQuery(obj, { sort?, skipEmpty?, encode?, excludeKeys? })", desc: "按字典序、去空值等规则拼接请求或签名查询串。" },
  canonicalSignString: { sig: "ctx.utils.canonicalSignString(params, opts?)", desc: "生成常用于开放平台鉴权的规范签名源串。" },
  jsonPath: { sig: "ctx.utils.jsonPath(objOrJson, '$.data..id')", desc: "按 JSONPath 语法提取嵌套数组与字段全部匹配结果。" },
  formEncode: { sig: "ctx.utils.formEncode(obj) => string", desc: "将普通对象编码为 application/x-www-form-urlencoded 文本。" },
};

export function resolveEditorHoverCard(params: {
  text: string;
  offset: number;
  wordRange: EditorRange;
  diagnostics: EditorDiagnostic[];
  envMap: Record<string, string>;
  globalsMap: Record<string, string>;
  secretKeys: Set<string>;
}): EditorHoverCardModel | null {
  const { text, offset, wordRange, diagnostics, envMap, globalsMap, secretKeys } = params;

  // 1. Diagnostic hover takes priority
  if (diagnostics.length > 0) {
    const d = diagnostics[0]!;
    return {
      title: `${d.source ?? "诊断"} · 第 ${d.range.start.line + 1} 行`,
      badge: d.severity === "error" ? "语法错误" : "警告",
      badgeTone: d.severity === "error" ? "destructive" : "warning",
      description: d.message,
      range: d.range,
    };
  }

  // 2. Check `{{template}}` enclosure around cursor offset
  const openIdx = text.lastIndexOf("{{", offset);
  const closeIdx = text.indexOf("}}", Math.max(0, offset - 1));
  if (openIdx >= 0 && closeIdx >= offset) {
    const prevClose = text.lastIndexOf("}}", offset - 1);
    if (prevClose < openIdx) {
      const rawKey = text.slice(openIdx + 2, closeIdx).trim();
      const range = positionOfRange(text, openIdx, closeIdx + 2);
      if (rawKey) {
        const isSecret = secretKeys.has(rawKey);
        if (Object.prototype.hasOwnProperty.call(envMap, rawKey)) {
          return {
            title: `{{${rawKey}}}`,
            badge: "当前环境",
            badgeTone: "primary",
            value: isSecret ? "••••••（已设密）" : envMap[rawKey] || "(空字符串)",
            description: "发包时自动替换为当前环境变量值（前置脚本 ctx.env.set 可覆盖）。",
            range,
          };
        }
        if (Object.prototype.hasOwnProperty.call(globalsMap, rawKey)) {
          return {
            title: `{{${rawKey}}}`,
            badge: "全局变量",
            badgeTone: "success",
            value: isSecret ? "••••••（已设密）" : globalsMap[rawKey] || "(空字符串)",
            description: "跨环境共享的全局变量。",
            range,
          };
        }
        const dyn = resolveDynamicPreviewValue(rawKey);
        if (dyn !== null) {
          return {
            title: `{{${rawKey}}}`,
            badge: "动态 Mock",
            badgeTone: "primary",
            value: `每次发包动态生成: ${dyn}`,
            description: "内置动态函数，发包瞬间生成最新随机/时间值。",
            range,
          };
        }
        return {
          title: `{{${rawKey}}}`,
          badge: "未定义变量",
          badgeTone: "warning",
          description: "未在当前环境、全局变量或内置 Mock 列表中找到此名称。",
          range,
        };
      }
    }
  }

  // 3. Extract hovered word & check `ctx.*` / `pm.*` docs
  const starts = computeLineStarts(text);
  const wordStartOff = (starts[wordRange.start.line] ?? 0) + wordRange.start.column;
  const wordEndOff = (starts[wordRange.end.line] ?? 0) + wordRange.end.column;
  const word = text.slice(wordStartOff, wordEndOff).trim();
  const doc = word ? API_HOVER_DOCS[word] : undefined;
  if (doc) {
    return {
      title: doc.sig,
      badge: "API 文档",
      badgeTone: "neutral",
      description: doc.desc,
      range: wordRange,
    };
  }

  return null;
}

// ============================================================================
// Template-Safe JSON Formatter & Tokenizer-Safe JS Script Formatter
// ============================================================================

export function formatJsonWithTemplates(raw: string): { ok: true; formatted: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, formatted: "" };

  // Strip comments/trailing commas outside strings, then protect unquoted `{{...}}` using unique sentinels
  const sentinels: Array<{ token: string; expr: string }> = [];
  let stripped = "";
  let inStr = false;
  let esc = false;
  let inLine = false;
  let inBlock = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1] ?? "";
    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        stripped += "\n";
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      stripped += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      stripped += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i += 1;
      continue;
    }
    if (ch === "{" && next === "{") {
      const close = trimmed.indexOf("}}", i + 2);
      if (close >= 0) {
        const expr = trimmed.slice(i, close + 2);
        const token = `"__MW_TPL_${sentinels.length}__"`;
        sentinels.push({ token, expr });
        stripped += token;
        i = close + 1;
        continue;
      }
    }
    stripped += ch;
  }

  // Remove trailing commas
  let noTrailing = "";
  inStr = false;
  esc = false;
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i]!;
    if (inStr) {
      noTrailing += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      noTrailing += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < stripped.length && /\s/.test(stripped[j]!)) j += 1;
      if (stripped[j] === "}" || stripped[j] === "]") continue;
    }
    noTrailing += ch;
  }

  try {
    const parsed = JSON.parse(noTrailing);
    let formatted = JSON.stringify(parsed, null, 2);
    for (const s of sentinels) {
      formatted = formatted.split(s.token).join(s.expr);
    }
    return { ok: true, formatted };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function formatJsScript(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let indent = 0;
  let inBlockComment = false;
  let blankRun = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      blankRun += 1;
      if (out.length > 0 && blankRun <= 1) out.push("");
      continue;
    }
    blankRun = 0;

    let closePrefix = 0;
    if (!inBlockComment) {
      for (let i = 0; i < trimmed.length; i += 1) {
        const ch = trimmed[i]!;
        if (ch === "}" || ch === "]" || ch === ")") closePrefix += 1;
        else break;
      }
    }
    const lineIndent = Math.max(0, indent - closePrefix);
    out.push(`${"  ".repeat(lineIndent)}${trimmed}`);

    // Update brace balance safely (skipping strings and comments)
    let inStr: string | null = null;
    let esc = false;
    let delta = 0;
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i]!;
      const next = trimmed[i + 1] ?? "";
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inStr = ch;
        continue;
      }
      if (ch === "{" || ch === "[" || ch === "(") delta += 1;
      else if (ch === "}" || ch === "]" || ch === ")") delta -= 1;
    }
    indent = Math.max(0, indent + delta);
  }

  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}
