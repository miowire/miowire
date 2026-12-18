import type { ApiRunResult, CaptureSseEvent } from "miowire-native";
import type {
  ApiAssertionEvalResult,
  ApiAssertionRule,
  ApiEnvColor,
  ApiExtractionEvalResult,
  ApiExtractionRule,
  ApiKeyValueRow,
} from "../types/api";

// ============================================================================
// Environment Semantic Color Palette
// ============================================================================

export function envColorHex(color: ApiEnvColor | undefined, dark: boolean): string {
  switch (color) {
    case "green":
      return dark ? "#30D158" : "#248A3D";
    case "blue":
      return dark ? "#0A84FF" : "#007AFF";
    case "orange":
      return dark ? "#FF9F0A" : "#C96400";
    case "red":
      return dark ? "#FF453A" : "#FF3B30";
    case "purple":
      return dark ? "#BF5AF2" : "#AF52DE";
    case "cyan":
      return dark ? "#64D2FF" : "#0088CC";
    default:
      return dark ? "#98989D" : "#5C5C62";
  }
}

// ============================================================================
// JSON Comment & Trailing Comma Stripper (Preserves string literals safely)
// ============================================================================

function stripWithSpans(
  raw: string,
  edits: Array<{ start: number; end: number; text: string }>,
): string {
  if (edits.length === 0) return raw;
  edits.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start > cursor) parts.push(raw.slice(cursor, edit.start));
    if (edit.text) parts.push(edit.text);
    cursor = edit.end;
  }
  if (cursor < raw.length) parts.push(raw.slice(cursor));
  return parts.join("");
}

export function stripJsonCommentsAndTrailingCommas(raw: string): string {
  const n = raw.length;
  if (n === 0) return raw;
  const hasComments = raw.includes("//") || raw.includes("/*");
  if (!hasComments) {
    if (!raw.includes(",")) return raw;
    try {
      JSON.parse(raw);
      return raw;
    } catch {
      // May contain trailing commas before } or ]; scan once to strip them cleanly
    }
  }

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
      edits.push({ start, end: i, text: "" });
      continue;
    }

    if (code === 47 /* / */ && next === 42 /* * */) {
      const start = i;
      i += 2;
      let newlines = "";
      while (i < n) {
        const c = raw.charCodeAt(i);
        if (c === 42 /* * */ && i + 1 < n && raw.charCodeAt(i + 1) === 47 /* / */) {
          i += 2;
          break;
        }
        if (c === 10 /* \n */) newlines += "\n";
        i += 1;
      }
      edits.push({ start, end: i, text: newlines });
      i -= 1;
      continue;
    }

    if (code === 44 /* , */) {
      pendingComma = i;
      continue;
    }

    if (code === 32 || code === 9 || code === 10 || code === 13) {
      continue;
    }

    if ((code === 125 /* } */ || code === 93 /* ] */) && pendingComma >= 0) {
      edits.push({ start: pendingComma, end: pendingComma + 1, text: "" });
      pendingComma = -1;
      continue;
    }

    pendingComma = -1;
  }

  return stripWithSpans(raw, edits);
}

// ============================================================================
// URL Path Parameter Extraction & Substitution (`:id` & `{id}`, ignoring `{{var}}`)
// ============================================================================

function getUrlPathPart(rawUrl: string): string {
  const withoutQuery = rawUrl.split(/[?#]/)[0] ?? "";
  // Strip `scheme://authority` if present, keeping starting `/`
  const schemeIdx = withoutQuery.indexOf("://");
  if (schemeIdx >= 0) {
    const slashIdx = withoutQuery.indexOf("/", schemeIdx + 3);
    return slashIdx >= 0 ? withoutQuery.slice(slashIdx) : "";
  }
  const firstSlash = withoutQuery.indexOf("/");
  return firstSlash >= 0 ? withoutQuery.slice(firstSlash) : "";
}

export function extractPathParamKeys(rawUrl: string): string[] {
  const path = getUrlPathPart(rawUrl);
  if (!path) return [];
  const keys: string[] = [];
  const seen = new Set<string>();

  // Remove `{{template}}` placeholders first so `{param}` never matches double braces
  const masked = path.replace(/\{\{[^}]*\}\}/g, "");

  for (const seg of masked.split("/")) {
    if (!seg) continue;
    if (seg.startsWith(":") && seg.length > 1) {
      const key = seg.slice(1).trim();
      if (key && !/^\d+$/.test(key) && !seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
    const braceRe = /\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g;
    let m: RegExpExecArray | null = null;
    while ((m = braceRe.exec(seg)) !== null) {
      const key = m[1]!.trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
}

export function applyPathParamsToUrl(rawUrl: string, rows: ApiKeyValueRow[]): string {
  const valMap = new Map<string, string>();
  for (const r of rows) {
    if (r.enabled && r.key.trim() && r.value !== "") {
      valMap.set(r.key.trim(), r.value);
    }
  }
  if (valMap.size === 0) return rawUrl;

  const qIdx = rawUrl.indexOf("?");
  const hIdx = rawUrl.indexOf("#");
  const splitAt = qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : rawUrl.length;
  const base = rawUrl.slice(0, splitAt);
  const suffix = rawUrl.slice(splitAt);

  const schemeIdx = base.indexOf("://");
  let prefix = "";
  let path = base;
  if (schemeIdx >= 0) {
    const slashIdx = base.indexOf("/", schemeIdx + 3);
    if (slashIdx < 0) return rawUrl;
    prefix = base.slice(0, slashIdx);
    path = base.slice(slashIdx);
  }

  const nextPath = path
    .split("/")
    .map((seg) => {
      if (seg.startsWith(":")) {
        const k = seg.slice(1).trim();
        const v = valMap.get(k);
        if (v !== undefined) return v.includes("{{") ? v : encodeURIComponent(v);
      }
      return seg.replace(/(?<!\{)\{([A-Za-z_][A-Za-z0-9_.-]*)\}(?!\})/g, (full, k: string) => {
        const v = valMap.get(k.trim());
        if (v === undefined) return full;
        return v.includes("{{") ? v : encodeURIComponent(v);
      });
    })
    .join("/");

  return `${prefix}${nextPath}${suffix}`;
}

// ============================================================================
// Minimal JSONPath Evaluator (`$`, `$.a.b[0]`, `$[*].id`, `$['x-key']`)
// ============================================================================

type PathToken = string | number | "*";

function tokenizeJsonPath(expr: string): PathToken[] | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  let i = 0;
  if (trimmed[0] === "$") {
    i = 1;
    if (trimmed[i] === ".") i += 1;
  }
  const tokens: PathToken[] = [];
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (ch === ".") {
      i += 1;
      continue;
    }
    if (ch === "*") {
      tokens.push("*");
      i += 1;
      continue;
    }
    if (ch === "[") {
      const close = trimmed.indexOf("]", i + 1);
      if (close < 0) return null;
      const inner = trimmed.slice(i + 1, close).trim();
      if (inner === "*") {
        tokens.push("*");
      } else if (/^\d+$/.test(inner)) {
        tokens.push(Number(inner));
      } else if (
        (inner.startsWith("'") && inner.endsWith("'")) ||
        (inner.startsWith('"') && inner.endsWith('"'))
      ) {
        tokens.push(inner.slice(1, -1));
      } else if (inner) {
        tokens.push(inner);
      }
      i = close + 1;
      continue;
    }
    let end = i;
    while (end < trimmed.length && trimmed[end] !== "." && trimmed[end] !== "[") {
      end += 1;
    }
    const seg = trimmed.slice(i, end).trim();
    if (seg) tokens.push(seg);
    i = end;
  }
  return tokens;
}

export function evalJsonPath(
  root: unknown,
  expr: string,
): { matched: boolean; values: unknown[]; primary: unknown } {
  const tokens = tokenizeJsonPath(expr);
  if (!tokens) return { matched: false, values: [], primary: undefined };
  if (tokens.length === 0) return { matched: true, values: [root], primary: root };

  let current: unknown[] = [root];
  for (const tok of tokens) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node === null || node === undefined) continue;
      if (tok === "*") {
        if (Array.isArray(node)) {
          next.push(...node);
        } else if (typeof node === "object") {
          next.push(...Object.values(node as Record<string, unknown>));
        }
      } else if (typeof tok === "number") {
        if (Array.isArray(node) && tok >= 0 && tok < node.length) {
          next.push(node[tok]);
        }
      } else if (typeof node === "object" && !Array.isArray(node)) {
        const rec = node as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(rec, tok)) {
          next.push(rec[tok]);
        }
      }
    }
    current = next;
    if (current.length === 0) break;
  }

  return {
    matched: current.length > 0,
    values: current,
    primary: current.length > 0 ? current[0] : undefined,
  };
}

export function stringifyJsonScalar(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null) return "null";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// ============================================================================
// Live Declarative Assertions & Variable Extractions
// ============================================================================

const parsedResponseJsonCache = new WeakMap<ApiRunResult, { ok: boolean; data: unknown }>();

export function parseResponseJsonSafe(res: ApiRunResult): { ok: boolean; data: unknown } {
  const cached = parsedResponseJsonCache.get(res);
  if (cached) return cached;
  const raw = res.responseBody.prettyJson ?? res.responseBody.text ?? "";
  let out: { ok: boolean; data: unknown };
  if (!raw.trim()) {
    out = { ok: false, data: undefined };
  } else {
    try {
      out = { ok: true, data: JSON.parse(raw) };
    } catch {
      out = { ok: false, data: undefined };
    }
  }
  parsedResponseJsonCache.set(res, out);
  return out;
}

export function evaluateDeclarativeAssertions(
  rules: ApiAssertionRule[],
  res: ApiRunResult,
): ApiAssertionEvalResult[] {
  const active = rules.filter((r) => r.enabled);
  if (active.length === 0) return [];
  const jsonParsed = parseResponseJsonSafe(res);

  return active.map((rule) => {
    let actualRaw: unknown = undefined;
    let matched = true;

    switch (rule.target) {
      case "status":
        actualRaw = res.status;
        break;
      case "durationMs":
        actualRaw = res.timing.totalMs;
        break;
      case "body":
        actualRaw = res.responseBody.text ?? "";
        break;
      case "header": {
        const targetKey = rule.expression.trim().toLowerCase();
        const found = res.responseHeaders.find((h) => h.name.toLowerCase() === targetKey);
        matched = Boolean(found);
        actualRaw = found?.value;
        break;
      }
      case "jsonpath": {
        if (!jsonParsed.ok) {
          matched = false;
          actualRaw = undefined;
        } else {
          const hit = evalJsonPath(jsonParsed.data, rule.expression);
          matched = hit.matched;
          actualRaw = hit.primary;
        }
        break;
      }
    }

    const actualStr = matched ? stringifyJsonScalar(actualRaw) : "(缺失)";
    const expStr = rule.expected;
    let passed = false;

    switch (rule.op) {
      case "exists":
        passed = matched && actualRaw !== undefined;
        break;
      case "notEmpty":
        passed = matched && actualRaw !== undefined && actualRaw !== null && actualStr.trim() !== "";
        break;
      case "eq":
        passed = matched && actualStr === expStr;
        break;
      case "neq":
        passed = matched && actualStr !== expStr;
        break;
      case "contains":
        passed = matched && actualStr.toLowerCase().includes(expStr.toLowerCase());
        break;
      case "lt": {
        const a = Number(actualRaw);
        const b = Number(expStr);
        passed = matched && Number.isFinite(a) && Number.isFinite(b) && a < b;
        break;
      }
      case "gt": {
        const a = Number(actualRaw);
        const b = Number(expStr);
        passed = matched && Number.isFinite(a) && Number.isFinite(b) && a > b;
        break;
      }
    }

    const displayName =
      rule.name.trim() ||
      `${rule.target}${rule.expression ? ` ${rule.expression}` : ""} ${rule.op} ${rule.expected}`.trim();

    return {
      id: rule.id,
      name: displayName,
      passed,
      actualPreview: actualStr.length > 96 ? `${actualStr.slice(0, 96)}…` : actualStr,
      expectedPreview: expStr,
      error: passed ? undefined : `实际值: ${actualStr}`,
    };
  });
}

export function evaluateDeclarativeExtractions(
  rules: ApiExtractionRule[],
  res: ApiRunResult,
): ApiExtractionEvalResult[] {
  const active = rules.filter((r) => r.enabled && r.variableKey.trim());
  if (active.length === 0) return [];
  const jsonParsed = parseResponseJsonSafe(res);

  return active.map((rule) => {
    let val: string | null = null;
    if (rule.source === "jsonpath") {
      if (jsonParsed.ok) {
        const hit = evalJsonPath(jsonParsed.data, rule.expression);
        if (hit.matched && hit.primary !== undefined && hit.primary !== null) {
          val = stringifyJsonScalar(hit.primary);
        }
      }
    } else if (rule.source === "header") {
      const k = rule.expression.trim().toLowerCase();
      const hit = res.responseHeaders.find((h) => h.name.toLowerCase() === k);
      if (hit) val = hit.value;
    } else if (rule.source === "cookie") {
      const k = rule.expression.trim();
      const hit = res.responseCookies.find((c) => c.name === k);
      if (hit) val = hit.value;
    }

    return {
      id: rule.id,
      variableKey: rule.variableKey.trim(),
      expression: rule.expression,
      value: val,
    };
  });
}

// ============================================================================
// AI LLM SSE Stream Detector (OpenAI / Anthropic / Gemini / Ollama)
// ============================================================================

export function parseAiSseStream(events: CaptureSseEvent[]): {
  isAiStream: boolean;
  model: string;
  content: string;
  reasoning: string;
  toolCalls: Array<{ name: string; args: string }>;
  tokenSummary: string;
} {
  let content = "";
  let reasoning = "";
  let model = "";
  let isAiStream = false;
  let promptTokens = 0;
  let completionTokens = 0;
  const toolMap = new Map<string, { name: string; args: string }>();

  for (const ev of events) {
    const trimmed = ev.data.trim();
    if (!trimmed || trimmed === "[DONE]") continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;

      if (typeof obj.model === "string" && !model) {
        model = obj.model;
      }

      // OpenAI ChatCompletions & Reasoning chunks
      if (Array.isArray(obj.choices)) {
        isAiStream = true;
        const c0 = obj.choices[0] as Record<string, unknown> | undefined;
        const delta = (c0?.delta ?? c0?.message) as Record<string, unknown> | undefined;
        if (delta) {
          if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
          if (typeof delta.content === "string") content += delta.content;
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
              const key = String(tc.index ?? tc.id ?? "0");
              const fn = (tc.function ?? {}) as Record<string, unknown>;
              const prev = toolMap.get(key) ?? { name: "", args: "" };
              if (typeof fn.name === "string" && fn.name) prev.name = fn.name;
              if (typeof fn.arguments === "string") prev.args += fn.arguments;
              toolMap.set(key, prev);
            }
          }
        }
        const usage = obj.usage as Record<string, unknown> | undefined;
        if (usage) {
          if (typeof usage.prompt_tokens === "number") promptTokens = usage.prompt_tokens;
          if (typeof usage.completion_tokens === "number") completionTokens = usage.completion_tokens;
        }
        continue;
      }

      // OpenAI Responses API
      if (obj.type === "response.output_text.delta" && typeof obj.delta === "string") {
        isAiStream = true;
        content += obj.delta;
        continue;
      }
      if (obj.type === "response.reasoning_summary_text.delta" && typeof obj.delta === "string") {
        isAiStream = true;
        reasoning += obj.delta;
        continue;
      }

      // Anthropic Messages SSE
      if (obj.type === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
        isAiStream = true;
        const d = obj.delta as Record<string, unknown>;
        if (d.type === "thinking_delta" && typeof d.thinking === "string") {
          reasoning += d.thinking;
        } else if (d.type === "text_delta" && typeof d.text === "string") {
          content += d.text;
        }
        continue;
      }

      // Gemini SSE
      if (Array.isArray(obj.candidates)) {
        isAiStream = true;
        const cand = obj.candidates[0] as Record<string, unknown> | undefined;
        const c = cand?.content as Record<string, unknown> | undefined;
        if (c && Array.isArray(c.parts)) {
          for (const part of c.parts as Array<Record<string, unknown>>) {
            if (part.thought === true && typeof part.text === "string") {
              reasoning += part.text;
            } else if (typeof part.text === "string") {
              content += part.text;
            }
          }
        }
        continue;
      }

      // Ollama JSON chunks
      if (obj.message && typeof obj.message === "object" && typeof (obj.message as Record<string, unknown>).content === "string") {
        isAiStream = true;
        content += String((obj.message as Record<string, unknown>).content);
      } else if (typeof obj.response === "string") {
        isAiStream = true;
        content += obj.response;
      }
    } catch {
      // Ignore plain non-JSON lines
    }
  }

  const tokenSummary =
    promptTokens > 0 || completionTokens > 0
      ? `${promptTokens} → ${completionTokens} tokens`
      : "";

  return {
    isAiStream,
    model,
    content,
    reasoning,
    toolCalls: Array.from(toolMap.values()),
    tokenSummary,
  };
}

// ============================================================================
// Secret Masking & Response Line Diff
// ============================================================================

export function isSensitiveHeaderName(name: string): boolean {
  const lc = name.trim().toLowerCase();
  return (
    lc === "authorization" ||
    lc === "proxy-authorization" ||
    lc === "cookie" ||
    lc === "set-cookie" ||
    lc === "x-api-key" ||
    lc.includes("token") ||
    lc.includes("secret") ||
    lc.includes("api-key")
  );
}

export function maskSecretText(text: string, secretValues: string[]): string {
  let out = text;
  for (const val of secretValues) {
    if (val && val.length >= 2) {
      out = out.split(val).join("••••••");
    }
  }
  return out;
}

export function buildResponseLineDiff(
  leftText: string,
  rightText: string,
): Array<{ kind: "same" | "add" | "del"; line: string }> {
  const a = leftText.split(/\r?\n/).slice(0, 600);
  const b = rightText.split(/\r?\n/).slice(0, 600);
  const m = a.length;
  const n = b.length;

  // Classic LCS DP matrix (bounded <= 600 lines for instant UI response)
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const out: Array<{ kind: "same" | "add" | "del"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", line: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", line: a[i]! });
      i += 1;
    } else {
      out.push({ kind: "add", line: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "del", line: a[i]! });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "add", line: b[j]! });
    j += 1;
  }
  return out;
}

export interface JsonTreeRow {
  path: string;
  keyLabel: string;
  depth: number;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  summary: string;
  rawValue: unknown;
  expandable: boolean;
}

export function buildJsonTreeRows(
  root: unknown,
  collapsedPaths: Set<string>,
  filterQuery: string,
  maxRows = 1200,
): { rows: JsonTreeRow[]; totalTruncated: boolean } {
  const rows: JsonTreeRow[] = [];
  const kw = filterQuery.trim().toLowerCase();
  let truncated = false;

  const visit = (val: unknown, path: string, keyLabel: string, depth: number) => {
    if (rows.length >= maxRows) {
      truncated = true;
      return;
    }
    const isArr = Array.isArray(val);
    const isObj = val !== null && typeof val === "object" && !isArr;
    const expandable = isArr || isObj;
    let kind: JsonTreeRow["kind"] = "null";
    let summary = "";

    if (isArr) {
      kind = "array";
      summary = `[ ${val.length} items ]`;
    } else if (isObj) {
      const keys = Object.keys(val as Record<string, unknown>);
      kind = "object";
      summary = `{ ${keys.length} fields }`;
    } else if (typeof val === "string") {
      kind = "string";
      summary =
        val.length > 240
          ? `${JSON.stringify(val.slice(0, 240))}… (${val.length} chars)`
          : JSON.stringify(val);
    } else if (typeof val === "number") {
      kind = "number";
      summary = String(val);
    } else if (typeof val === "boolean") {
      kind = "boolean";
      summary = String(val);
    } else {
      kind = "null";
      summary = "null";
    }

    const matchesFilter =
      !kw ||
      path.toLowerCase().includes(kw) ||
      keyLabel.toLowerCase().includes(kw) ||
      summary.toLowerCase().includes(kw);

    if (matchesFilter || expandable) {
      if (!kw || matchesFilter) {
        rows.push({
          path,
          keyLabel,
          depth,
          kind,
          summary,
          rawValue: val,
          expandable,
        });
      }
    }

    if (expandable && (!collapsedPaths.has(path) || Boolean(kw))) {
      if (isArr) {
        for (let i = 0; i < val.length; i += 1) {
          if (rows.length >= maxRows) {
            truncated = true;
            break;
          }
          visit(val[i], `${path}[${i}]`, `[${i}]`, depth + 1);
        }
      } else if (isObj) {
        const rec = val as Record<string, unknown>;
        for (const k of Object.keys(rec)) {
          if (rows.length >= maxRows) {
            truncated = true;
            break;
          }
          const childPath = /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)
            ? `${path}.${k}`
            : `${path}[${JSON.stringify(k)}]`;
          visit(rec[k], childPath, k, depth + 1);
        }
      }
    }
  };

  visit(root, "$", "$", 0);
  return { rows, totalTruncated: truncated };
}
