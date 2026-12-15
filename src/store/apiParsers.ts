import { Buffer } from "buffer";
import type {
  ApiAuthConfig,
  ApiBodyConfig,
  ApiCollectionFolder,
  ApiEnvVarRow,
  ApiEnvironment,
  ApiHttpMethod,
  ApiKeyValueRow,
  ApiRequestDraft,
  ApiSavedRequest,
} from "../types/api";
import {
  applyPathParamsToUrl,
  extractPathParamKeys,
  stripJsonCommentsAndTrailingCommas,
} from "./apiJsonTools";

let parserSeq = 1;
export function nextApiId(prefix: string): string {
  parserSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${parserSeq}`;
}

export function createEmptyKvRow(key = "", value = "", enabled = true): ApiKeyValueRow {
  return { id: nextApiId("kv"), enabled, key, value };
}

export function createDefaultAuth(): ApiAuthConfig {
  return {
    type: "none",
    bearerToken: "",
    basicUsername: "",
    basicPassword: "",
    apiKeyName: "X-API-Key",
    apiKeyValue: "",
    apiKeyIn: "header",
  };
}

export function createDefaultBody(mode: ApiBodyConfig["mode"] = "none", rawText = ""): ApiBodyConfig {
  return {
    mode,
    rawText,
    formRows: [],
  };
}

export function syncPathParamRows(
  url: string,
  existingRows: ApiKeyValueRow[] = [],
): ApiKeyValueRow[] {
  const keys = extractPathParamKeys(url);
  if (keys.length === 0) return [];
  const prevByKey = new Map<string, ApiKeyValueRow>();
  for (const r of existingRows) {
    if (r.key.trim()) prevByKey.set(r.key.trim(), r);
  }
  return keys.map((k) => {
    const prev = prevByKey.get(k);
    if (prev) return { ...prev, key: k };
    return createEmptyKvRow(k, "", true);
  });
}

export function createDefaultRequestDraft(partial?: Partial<ApiRequestDraft>): ApiRequestDraft {
  const rawUrl = partial?.url ?? "";
  return {
    name: partial?.name ?? "未命名请求",
    method: partial?.method ?? "GET",
    url: rawUrl,
    docs: partial?.docs ?? "",
    pathParams: partial?.pathParams
      ? syncPathParamRows(rawUrl, partial.pathParams)
      : syncPathParamRows(rawUrl, []),
    params: partial?.params ? partial.params.map((r) => ({ ...r })) : [],
    headers: partial?.headers ? partial.headers.map((r) => ({ ...r })) : [],
    auth: partial?.auth ? { ...createDefaultAuth(), ...partial.auth } : createDefaultAuth(),
    body: partial?.body
      ? {
          ...createDefaultBody(),
          ...partial.body,
          formRows: (partial.body.formRows ?? []).map((r) => ({ ...r })),
        }
      : createDefaultBody(),
    assertions: partial?.assertions ? partial.assertions.map((a) => ({ ...a })) : [],
    extractions: partial?.extractions ? partial.extractions.map((e) => ({ ...e })) : [],
    preScript: partial?.preScript ?? "",
    postScript: partial?.postScript ?? "",
    options: {
      timeoutMs: partial?.options?.timeoutMs ?? 30_000,
      followRedirects: partial?.options?.followRedirects ?? true,
      verifyTls: partial?.options?.verifyTls ?? true,
    },
  };
}

export function cloneRequestDraft(src: ApiRequestDraft): ApiRequestDraft {
  return createDefaultRequestDraft(src);
}

// ============================================================================
// Template-Safe URL <-> Query Params Sync (Preserves `{{variables}}`)
// ============================================================================

function safeDecodeQueryPart(raw: string): string {
  if (raw.includes("{{")) return raw;
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

function safeEncodeQueryPart(raw: string): string {
  if (!raw) return "";
  // Preserve `{{...}}` placeholders literally without percent-encoding braces
  const segments = raw.split(/(\{\{[^}]*\}\})/g);
  return segments
    .map((seg) => {
      if (seg.startsWith("{{") && seg.endsWith("}}")) return seg;
      return encodeURIComponent(seg).replace(/%20/g, "+");
    })
    .join("");
}

export function parseQueryRowsFromUrl(url: string, existingRows: ApiKeyValueRow[] = []): ApiKeyValueRow[] {
  const qIdx = url.indexOf("?");
  const disabledExisting = existingRows.filter((r) => !r.enabled && r.key.trim());
  if (qIdx < 0) return disabledExisting.map((r) => ({ ...r }));
  const hIdx = url.indexOf("#", qIdx);
  const queryStr = hIdx >= 0 ? url.slice(qIdx + 1, hIdx) : url.slice(qIdx + 1);
  if (!queryStr) return disabledExisting.map((r) => ({ ...r }));

  const parsed: ApiKeyValueRow[] = [];
  for (const part of queryStr.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = eq >= 0 ? safeDecodeQueryPart(part.slice(0, eq)) : safeDecodeQueryPart(part);
    const val = eq >= 0 ? safeDecodeQueryPart(part.slice(eq + 1)) : "";
    parsed.push(createEmptyKvRow(key, val, true));
  }
  return [...parsed, ...disabledExisting.map((r) => ({ ...r }))];
}

export function syncUrlWithQueryRows(url: string, rows: ApiKeyValueRow[]): string {
  const qIdx = url.indexOf("?");
  const hIdx = url.indexOf("#");
  const baseEnd = qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : url.length;
  const base = url.slice(0, baseEnd);
  const frag = hIdx >= 0 ? url.slice(hIdx) : "";
  const active = rows.filter((r) => r.enabled && (r.key.trim() !== "" || r.value !== ""));
  if (active.length === 0) return `${base}${frag}`;
  const parts = active.map((r) => {
    const k = safeEncodeQueryPart(r.key.trim());
    const v = safeEncodeQueryPart(r.value);
    return r.value === "" && !url.includes(`${k}=`) ? `${k}=` : `${k}=${v}`;
  });
  return `${base}?${parts.join("&")}${frag}`;
}

// ============================================================================
// Template Preview & URL Host Extraction
// ============================================================================

export function interpolateTemplatePreview(
  input: string,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
  opts?: { secretKeys?: Set<string> },
): { resolved: string; unresolved: string[] } {
  const unresolvedSet = new Set<string>();
  const resolved = input.replace(/\{\{([^}]+)\}\}/g, (full, rawKey: string) => {
    const k = rawKey.trim();
    if (!k) return full;
    const isSecret = Boolean(opts?.secretKeys?.has(k));
    if (Object.prototype.hasOwnProperty.call(envMap, k)) {
      return isSecret ? "••••••" : envMap[k]!;
    }
    if (Object.prototype.hasOwnProperty.call(globalsMap, k)) {
      return isSecret ? "••••••" : globalsMap[k]!;
    }
    if (k === "$timestamp") return String(Math.floor(Date.now() / 1000));
    if (k === "$timestampMs") return String(Date.now());
    if (k === "$isoTimestamp") return new Date().toISOString();
    if (k === "$uuid" || k === "$guid") return "<uuid>";
    if (k === "$randomInt") return "<0..999>";
    unresolvedSet.add(k);
    return full;
  });
  return { resolved, unresolved: Array.from(unresolvedSet) };
}

export function normalizeHttpMethodInput(raw: string): ApiHttpMethod {
  const up = raw.trim().toUpperCase();
  if (
    up === "GET" ||
    up === "POST" ||
    up === "PUT" ||
    up === "PATCH" ||
    up === "DELETE" ||
    up === "HEAD" ||
    up === "OPTIONS" ||
    up === "WS"
  ) {
    return up;
  }
  return "GET";
}

export function apiMethodColor(method: string, dark: boolean): string {
  switch (method.toUpperCase()) {
    case "GET":
      return dark ? "#30D158" : "#248A3D";
    case "POST":
      return dark ? "#FF9F0A" : "#C96400";
    case "PUT":
      return dark ? "#0A84FF" : "#007AFF";
    case "PATCH":
      return dark ? "#BF5AF2" : "#AF52DE";
    case "DELETE":
      return dark ? "#FF453A" : "#FF3B30";
    case "WS":
      return dark ? "#64D2FF" : "#0088CC";
    default:
      return dark ? "#98989D" : "#5C5C62";
  }
}

// ============================================================================
// cURL Command Parser
// ============================================================================

export function looksLikeCurlCommand(input: string): boolean {
  return /^\s*curl(?:\.exe)?(?:\s|$)/i.test(input);
}

function tokenizeShellCommand(raw: string): string[] {
  // Collapse Unix `\` + newline and PowerShell `` ` `` + newline / cmd `^` + newline continuations
  const normalized = raw
    .replace(/\\\r?\n/g, " ")
    .replace(/\^\r?\n/g, " ")
    .replace(/`\r?\n/g, " ");

  const tokens: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  let isDollarSingle = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (quote === "'") {
      if (isDollarSingle && ch === "\\" && i + 1 < normalized.length) {
        const next = normalized[i + 1]!;
        cur += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
        i += 1;
        continue;
      }
      if (ch === "'") {
        quote = null;
        isDollarSingle = false;
        inToken = true;
      } else {
        cur += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && i + 1 < normalized.length) {
        const next = normalized[i + 1]!;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          cur += next;
          i += 1;
          continue;
        }
      }
      if (ch === '"') {
        quote = null;
        inToken = true;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "$" && normalized[i + 1] === "'") {
      quote = "'";
      isDollarSingle = true;
      inToken = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < normalized.length) {
      cur += normalized[i + 1]!;
      inToken = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

export function parseCurlCommand(raw: string): ApiRequestDraft | null {
  if (!looksLikeCurlCommand(raw)) return null;
  const tokens = tokenizeShellCommand(raw);
  if (tokens.length === 0) return null;

  let method: ApiHttpMethod | null = null;
  let url = "";
  const headers: ApiKeyValueRow[] = [];
  const dataParts: string[] = [];
  const formRows: ApiKeyValueRow[] = [];
  let basicUserPass: string | null = null;
  let forceGet = false;
  let verifyTls = true;
  let followRedirects = true;

  const takeValue = (idx: number, flag: string): [string | undefined, number] => {
    const eq = flag.indexOf("=");
    if (eq >= 0) return [flag.slice(eq + 1), idx];
    return [tokens[idx + 1], idx + 1];
  };

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok === "-X" || tok.startsWith("--request")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) method = normalizeHttpMethodInput(val);
      i = nextI;
    } else if (tok.startsWith("-X") && tok.length > 2) {
      method = normalizeHttpMethodInput(tok.slice(2));
    } else if (tok === "-H" || tok.startsWith("--header")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) {
        const colon = val.indexOf(":");
        if (colon > 0) {
          headers.push(createEmptyKvRow(val.slice(0, colon).trim(), val.slice(colon + 1).trim()));
        }
      }
      i = nextI;
    } else if (
      tok === "-d" ||
      tok.startsWith("--data") ||
      tok === "--json"
    ) {
      const [val, nextI] = takeValue(i, tok);
      if (val !== undefined) dataParts.push(val);
      if (tok === "--json" && !headers.some((h) => h.key.toLowerCase() === "content-type")) {
        headers.push(createEmptyKvRow("Content-Type", "application/json"));
      }
      i = nextI;
    } else if (tok === "-F" || tok.startsWith("--form")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) {
        const eq = val.indexOf("=");
        if (eq > 0) formRows.push(createEmptyKvRow(val.slice(0, eq), val.slice(eq + 1)));
      }
      i = nextI;
    } else if (tok === "-u" || tok.startsWith("--user")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) basicUserPass = val;
      i = nextI;
    } else if (tok === "-b" || tok.startsWith("--cookie")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) headers.push(createEmptyKvRow("Cookie", val));
      i = nextI;
    } else if (tok === "-A" || tok.startsWith("--user-agent")) {
      const [val, nextI] = takeValue(i, tok);
      if (val) headers.push(createEmptyKvRow("User-Agent", val));
      i = nextI;
    } else if (tok === "--url") {
      const [val, nextI] = takeValue(i, tok);
      if (val) url = val;
      i = nextI;
    } else if (tok === "-G" || tok === "--get") {
      forceGet = true;
    } else if (tok === "-k" || tok === "--insecure") {
      verifyTls = false;
    } else if (tok === "-L" || tok === "--location") {
      followRedirects = true;
    } else if (tok === "-I" || tok === "--head") {
      method = "HEAD";
    } else if (tok === "--compressed" || tok === "-s" || tok === "--silent" || tok === "-v" || tok === "--verbose") {
      continue;
    } else if (!tok.startsWith("-") && !url) {
      url = tok;
    }
  }

  if (!url) return null;
  if (!/^https?:\/\//i.test(url) && !/^wss?:\/\//i.test(url)) {
    url = `https://${url}`;
  }

  const finalMethod: ApiHttpMethod = forceGet
    ? "GET"
    : method ?? (dataParts.length > 0 || formRows.length > 0 ? "POST" : "GET");

  let bodyCfg = createDefaultBody("none", "");
  if (formRows.length > 0) {
    bodyCfg = { mode: "multipart", rawText: "", formRows };
  } else if (dataParts.length > 0) {
    const joined = dataParts.join("&");
    const ct = headers.find((h) => h.key.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
    const trimmed = joined.trim();
    if (ct.includes("x-www-form-urlencoded")) {
      bodyCfg = {
        mode: "urlencoded",
        rawText: joined,
        formRows: parseQueryRowsFromUrl(`?${joined}`),
      };
    } else if (ct.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
      let pretty = joined;
      try {
        pretty = JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        // Preserve raw if template vars inside JSON
      }
      bodyCfg = { mode: "json", rawText: pretty, formRows: [] };
    } else {
      bodyCfg = { mode: "raw", rawText: joined, formRows: [] };
    }
  }

  const auth = createDefaultAuth();
  if (basicUserPass !== null) {
    const colon = basicUserPass.indexOf(":");
    auth.type = "basic";
    auth.basicUsername = colon >= 0 ? basicUserPass.slice(0, colon) : basicUserPass;
    auth.basicPassword = colon >= 0 ? basicUserPass.slice(colon + 1) : "";
  }

  let name = url;
  try {
    const clean = url.replace(/\{\{[^}]+\}\}/g, "placeholder");
    const u = new URL(clean);
    name = u.pathname || "/";
  } catch {
    name = url.slice(0, 32);
  }

  return createDefaultRequestDraft({
    name,
    method: finalMethod,
    url,
    params: parseQueryRowsFromUrl(url),
    headers,
    auth,
    body: bodyCfg,
    options: { timeoutMs: 30_000, followRedirects, verifyTls },
  });
}

// ============================================================================
// OpenAPI 3.x / Swagger 2.0 / Postman Collection v2.1 Importer
// ============================================================================

export interface ImportedApiWorkspace {
  folders: ApiCollectionFolder[];
  requests: ApiSavedRequest[];
  environment: ApiEnvironment | null;
  summaryLabel: string;
}

function resolveOpenApiSchemaSample(
  schema: unknown,
  rootSpec: Record<string, unknown>,
  depth = 0,
): unknown {
  if (!schema || typeof schema !== "object" || depth > 5) return {};
  const s = schema as Record<string, unknown>;
  if (typeof s.$ref === "string") {
    const refPath = s.$ref.replace(/^#\//, "").split("/");
    let cur: unknown = rootSpec;
    for (const seg of refPath) {
      if (cur && typeof cur === "object" && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        cur = null;
        break;
      }
    }
    return cur ? resolveOpenApiSchemaSample(cur, rootSpec, depth + 1) : {};
  }
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  if (s.type === "array" || s.items) {
    return [resolveOpenApiSchemaSample(s.items, rootSpec, depth + 1)];
  }
  if (s.type === "integer" || s.type === "number") return 0;
  if (s.type === "boolean") return true;
  if (s.type === "string") {
    if (s.format === "email") return "user@example.com";
    if (s.format === "uuid") return "{{$uuid}}";
    if (s.format === "date-time") return "{{$isoTimestamp}}";
    return "string";
  }
  if (s.properties && typeof s.properties === "object") {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s.properties as Record<string, unknown>)) {
      obj[k] = resolveOpenApiSchemaSample(v, rootSpec, depth + 1);
    }
    return obj;
  }
  return {};
}

function parseOpenApiSpec(spec: Record<string, unknown>): ImportedApiWorkspace {
  const info = (spec.info ?? {}) as Record<string, unknown>;
  const rootTitle = String(info.title ?? "OpenAPI 接口集").trim() || "OpenAPI 接口集";
  const servers = Array.isArray(spec.servers) ? spec.servers : [];
  const firstServer =
    servers[0] && typeof servers[0] === "object"
      ? String((servers[0] as Record<string, unknown>).url ?? "").trim()
      : typeof spec.host === "string"
        ? `https://${spec.host}${typeof spec.basePath === "string" ? spec.basePath : ""}`
        : "";

  const rootFolderId = nextApiId("fld");
  const folders: ApiCollectionFolder[] = [
    { id: rootFolderId, name: rootTitle, parentId: null, expanded: true },
  ];
  const tagFolders = new Map<string, string>();
  const requests: ApiSavedRequest[] = [];

  const getTagFolder = (tag?: string): string => {
    const tName = tag?.trim();
    if (!tName) return rootFolderId;
    const existing = tagFolders.get(tName);
    if (existing) return existing;
    const fid = nextApiId("fld");
    folders.push({ id: fid, name: tName, parentId: rootFolderId, expanded: true });
    tagFolders.set(tName, fid);
    return fid;
  };

  const paths = (spec.paths ?? {}) as Record<string, unknown>;
  const httpMethods = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

  for (const [rawPath, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const pObj = pathItem as Record<string, unknown>;
    const pathParams = Array.isArray(pObj.parameters) ? pObj.parameters : [];

    for (const [mKey, opVal] of Object.entries(pObj)) {
      if (!httpMethods.has(mKey.toLowerCase()) || !opVal || typeof opVal !== "object") continue;
      const op = opVal as Record<string, unknown>;
      const method = normalizeHttpMethodInput(mKey);
      const tags = Array.isArray(op.tags) ? op.tags : [];
      const folderId = getTagFolder(typeof tags[0] === "string" ? tags[0] : undefined);
      const opTitle =
        String(op.summary ?? op.operationId ?? `${method} ${rawPath}`).trim() || `${method} ${rawPath}`;

      const cleanPath = rawPath.replace(/\{([^}]+)\}/g, "{{$1}}");
      const baseUrlExpr = firstServer ? `{{base_url}}${cleanPath.startsWith("/") ? "" : "/"}${cleanPath}` : cleanPath;

      const allParams = [
        ...pathParams,
        ...(Array.isArray(op.parameters) ? op.parameters : []),
      ];
      const queryRows: ApiKeyValueRow[] = [];
      const headerRows: ApiKeyValueRow[] = [];
      for (const p of allParams) {
        if (!p || typeof p !== "object") continue;
        const po = p as Record<string, unknown>;
        const pName = String(po.name ?? "").trim();
        if (!pName) continue;
        const sample =
          po.example !== undefined ? String(po.example) : `{{${pName}}}`;
        if (po.in === "query") queryRows.push(createEmptyKvRow(pName, sample));
        else if (po.in === "header") headerRows.push(createEmptyKvRow(pName, sample));
      }

      let bodyCfg = createDefaultBody("none", "");
      const reqBody = op.requestBody as Record<string, unknown> | undefined;
      const content = (reqBody?.content ?? {}) as Record<string, unknown>;
      const jsonMedia = content["application/json"] as Record<string, unknown> | undefined;
      if (jsonMedia) {
        const sampleObj = jsonMedia.example ?? resolveOpenApiSchemaSample(jsonMedia.schema, spec);
        bodyCfg = createDefaultBody("json", JSON.stringify(sampleObj, null, 2));
        if (!headerRows.some((h) => h.key.toLowerCase() === "content-type")) {
          headerRows.push(createEmptyKvRow("Content-Type", "application/json"));
        }
      }

      const fullUrl = syncUrlWithQueryRows(baseUrlExpr, queryRows);
      requests.push({
        id: nextApiId("req"),
        folderId,
        updatedAt: Date.now(),
        draft: createDefaultRequestDraft({
          name: opTitle,
          method,
          url: fullUrl,
          params: queryRows,
          headers: headerRows,
          body: bodyCfg,
        }),
      });
    }
  }

  const environment: ApiEnvironment | null = firstServer
    ? {
        id: nextApiId("env"),
        name: `${rootTitle} Env`,
        variables: [
          { id: nextApiId("var"), enabled: true, key: "base_url", value: firstServer.replace(/\/+$/, ""), secret: false },
        ],
      }
    : null;

  return {
    folders,
    requests,
    environment,
    summaryLabel: `OpenAPI · ${requests.length} 个接口`,
  };
}

function parsePostmanUrl(rawUrl: unknown): string {
  if (typeof rawUrl === "string") return rawUrl;
  if (rawUrl && typeof rawUrl === "object") {
    const u = rawUrl as Record<string, unknown>;
    if (typeof u.raw === "string" && u.raw.trim()) return u.raw;
    const proto = typeof u.protocol === "string" ? u.protocol : "https";
    const host = Array.isArray(u.host) ? u.host.join(".") : String(u.host ?? "");
    const path = Array.isArray(u.path) ? `/${u.path.join("/")}` : "";
    return `${proto}://${host}${path}`;
  }
  return "";
}

function parsePostmanItems(
  items: unknown[],
  parentFolderId: string | null,
  folders: ApiCollectionFolder[],
  requests: ApiSavedRequest[],
): void {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name ?? "Untitled").trim() || "Untitled";
    if (Array.isArray(obj.item)) {
      const fid = nextApiId("fld");
      folders.push({ id: fid, name, parentId: parentFolderId, expanded: true });
      parsePostmanItems(obj.item, fid, folders, requests);
      continue;
    }
    if (obj.request && typeof obj.request === "object") {
      const req = obj.request as Record<string, unknown>;
      const method = normalizeHttpMethodInput(String(req.method ?? "GET"));
      const url = parsePostmanUrl(req.url);
      const headers: ApiKeyValueRow[] = Array.isArray(req.header)
        ? (req.header as Array<Record<string, unknown>>)
            .filter((h) => h && h.key)
            .map((h) => createEmptyKvRow(String(h.key), String(h.value ?? ""), h.disabled !== true))
        : [];
      let bodyCfg = createDefaultBody("none", "");
      if (req.body && typeof req.body === "object") {
        const b = req.body as Record<string, unknown>;
        if (b.mode === "raw") {
          const raw = String(b.raw ?? "");
          const trimmed = raw.trim();
          bodyCfg = createDefaultBody(
            trimmed.startsWith("{") || trimmed.startsWith("[") ? "json" : "raw",
            raw,
          );
        } else if (b.mode === "urlencoded" && Array.isArray(b.urlencoded)) {
          bodyCfg = {
            mode: "urlencoded",
            rawText: "",
            formRows: (b.urlencoded as Array<Record<string, unknown>>).map((r) =>
              createEmptyKvRow(String(r.key ?? ""), String(r.value ?? ""), r.disabled !== true),
            ),
          };
        }
      }
      requests.push({
        id: nextApiId("req"),
        folderId: parentFolderId,
        updatedAt: Date.now(),
        draft: createDefaultRequestDraft({
          name,
          method,
          url,
          params: parseQueryRowsFromUrl(url),
          headers,
          body: bodyCfg,
        }),
      });
    }
  }
}

export function importOpenApiOrPostmanJson(rawText: string): ImportedApiWorkspace | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  if (obj.openapi || obj.swagger || obj.paths) {
    return parseOpenApiSpec(obj);
  }

  if (Array.isArray(obj.item)) {
    const info = (obj.info ?? {}) as Record<string, unknown>;
    const rootName = String(info.name ?? "Postman 集合").trim() || "Postman 集合";
    const rootId = nextApiId("fld");
    const folders: ApiCollectionFolder[] = [
      { id: rootId, name: rootName, parentId: null, expanded: true },
    ];
    const requests: ApiSavedRequest[] = [];
    parsePostmanItems(obj.item, rootId, folders, requests);
    const vars: ApiEnvVarRow[] = Array.isArray(obj.variable)
      ? (obj.variable as Array<Record<string, unknown>>).map((v) => ({
          id: nextApiId("var"),
          enabled: v.disabled !== true,
          key: String(v.key ?? ""),
          value: String(v.value ?? ""),
          secret: false,
        }))
      : [];
    return {
      folders,
      requests,
      environment:
        vars.length > 0
          ? { id: nextApiId("env"), name: `${rootName} Vars`, variables: vars }
          : null,
      summaryLabel: `Postman · ${requests.length} 个接口`,
    };
  }

  return null;
}

export function importPostmanEnvironmentJson(rawText: string): ApiEnvironment | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.values)) return null;
  const name = String(obj.name ?? "Postman 环境").trim() || "Postman 环境";
  const vars: ApiEnvVarRow[] = [];
  for (const row of obj.values as Array<Record<string, unknown>>) {
    if (!row || typeof row !== "object") continue;
    const key = String(row.key ?? "").trim();
    if (!key) continue;
    vars.push({
      id: nextApiId("var"),
      enabled: row.enabled !== false,
      key,
      value: String(row.value ?? ""),
      secret: String(row.type ?? "").toLowerCase() === "secret",
    });
  }
  return {
    id: nextApiId("env"),
    name,
    color: "orange",
    isProduction: /prod/i.test(name),
    variables: vars,
  };
}

// ============================================================================
// Code Snippet Generator (cURL / Fetch / Python / Rust)
// ============================================================================

function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function materializeDraftPayload(
  draft: ApiRequestDraft,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
): { url: string; method: string; headers: Array<{ name: string; value: string }>; body: string } {
  const urlWithPath = applyPathParamsToUrl(draft.url.trim(), draft.pathParams);
  let url = interpolateTemplatePreview(urlWithPath, envMap, globalsMap).resolved;
  const headers: Array<{ name: string; value: string }> = draft.headers
    .filter((h) => h.enabled && h.key.trim())
    .map((h) => ({
      name: h.key.trim(),
      value: interpolateTemplatePreview(h.value, envMap, globalsMap).resolved,
    }));

  // Apply Auth
  if (draft.auth.type === "bearer" && draft.auth.bearerToken.trim()) {
    const tok = interpolateTemplatePreview(draft.auth.bearerToken.trim(), envMap, globalsMap).resolved;
    if (!headers.some((h) => h.name.toLowerCase() === "authorization")) {
      headers.push({ name: "Authorization", value: `Bearer ${tok}` });
    }
  } else if (draft.auth.type === "basic" && draft.auth.basicUsername) {
    const u = interpolateTemplatePreview(draft.auth.basicUsername, envMap, globalsMap).resolved;
    const p = interpolateTemplatePreview(draft.auth.basicPassword, envMap, globalsMap).resolved;
    if (!headers.some((h) => h.name.toLowerCase() === "authorization")) {
      const encoded = Buffer.from(`${u}:${p}`, "utf8").toString("base64");
      headers.push({ name: "Authorization", value: `Basic ${encoded}` });
    }
  } else if (draft.auth.type === "apikey" && draft.auth.apiKeyName.trim()) {
    const k = draft.auth.apiKeyName.trim();
    const v = interpolateTemplatePreview(draft.auth.apiKeyValue, envMap, globalsMap).resolved;
    if (draft.auth.apiKeyIn === "query") {
      url = syncUrlWithQueryRows(url, [...parseQueryRowsFromUrl(url), createEmptyKvRow(k, v)]);
    } else if (!headers.some((h) => h.name.toLowerCase() === k.toLowerCase())) {
      headers.push({ name: k, value: v });
    }
  }

  let body = "";
  if (draft.body.mode === "json" || draft.body.mode === "raw") {
    const rawInterpolated = interpolateTemplatePreview(draft.body.rawText, envMap, globalsMap).resolved;
    body =
      draft.body.mode === "json"
        ? stripJsonCommentsAndTrailingCommas(rawInterpolated)
        : rawInterpolated;
    if (
      draft.body.mode === "json" &&
      body.trim() &&
      !headers.some((h) => h.name.toLowerCase() === "content-type")
    ) {
      headers.push({ name: "Content-Type", value: "application/json" });
    }
  } else if (draft.body.mode === "urlencoded" || draft.body.mode === "multipart") {
    const active = draft.body.formRows.filter((r) => r.enabled && r.key.trim());
    if (active.length > 0) {
      body = active
        .map((r) => {
          const k = encodeURIComponent(r.key.trim());
          const v = encodeURIComponent(
            interpolateTemplatePreview(r.value, envMap, globalsMap).resolved,
          );
          return `${k}=${v}`;
        })
        .join("&");
      if (!headers.some((h) => h.name.toLowerCase() === "content-type")) {
        headers.push({ name: "Content-Type", value: "application/x-www-form-urlencoded" });
      }
    }
  }

  return { url, method: draft.method === "WS" ? "GET" : draft.method, headers, body };
}

export function generateCodeSnippet(
  draft: ApiRequestDraft,
  envMap: Record<string, string>,
  globalsMap: Record<string, string>,
  lang: "curl" | "fetch" | "python" | "rust",
): string {
  const { url, method, headers, body } = materializeDraftPayload(draft, envMap, globalsMap);
  const safeUrl = url || "https://example.com";

  if (lang === "curl") {
    const lines = [`curl -X ${method} ${shellSingleQuote(safeUrl)}`];
    for (const h of headers) {
      lines.push(`  -H ${shellSingleQuote(`${h.name}: ${h.value}`)}`);
    }
    if (body) {
      lines.push(`  --data-raw ${shellSingleQuote(body)}`);
    }
    return lines.join(" \\\n");
  }

  if (lang === "fetch") {
    const headerObj: Record<string, string> = {};
    for (const h of headers) headerObj[h.name] = h.value;
    const opts: Record<string, unknown> = { method };
    if (headers.length > 0) opts.headers = headerObj;
    if (body && method !== "GET" && method !== "HEAD") opts.body = body;
    return `const res = await fetch(${JSON.stringify(safeUrl)}, ${JSON.stringify(opts, null, 2)});\nconst data = await res.text();\nconsole.log(res.status, data);`;
  }

  if (lang === "python") {
    const hdrLines = headers
      .map((h) => `    ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)},`)
      .join("\n");
    const hdrBlock = headers.length > 0 ? `headers = {\n${hdrLines}\n}\n` : "headers = {}\n";
    const dataLine = body ? `data = ${JSON.stringify(body)}\n` : "";
    const dataArg = body ? ", data=data" : "";
    return `import requests\n\nurl = ${JSON.stringify(safeUrl)}\n${hdrBlock}${dataLine}resp = requests.request(${JSON.stringify(method)}, url, headers=headers${dataArg}, timeout=30)\nprint(resp.status_code, resp.text)`;
  }

  const hdrCalls = headers
    .map((h) => `    .header(${JSON.stringify(h.name)}, ${JSON.stringify(h.value)})`)
    .join("\n");
  const bodyCall = body ? `\n    .body(${JSON.stringify(body)})` : "";
  return `let client = reqwest::Client::new();\nlet res = client\n    .request(reqwest::Method::${method}, ${JSON.stringify(safeUrl)})${hdrCalls ? `\n${hdrCalls}` : ""}${bodyCall}\n    .send()\n    .await?;\nprintln!("{} {}", res.status(), res.text().await?);`;
}
