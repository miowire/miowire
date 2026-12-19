import type { DataTableColumn, DataTableSort } from "../../ui";
import type { CaptureFlowDetail } from "miowire-native";

export type InspectorTab = "response" | "request" | "split" | "overview" | "messages";
export type ReqSubTab = "params" | "headers" | "cookies" | "body";
export type RespSubTab = "body" | "headers" | "cookies" | "preview";
export type BodyViewMode = "pretty" | "raw" | "hex";


export interface FlowTableRowData {
  [key: string]: unknown;
  id: string;
  status: string;
  method: string;
  url: string;
  proto: string;
  type: string;
  size: string;
  time: string;
  process: string;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function shortContentType(ct: string): string {
  const base = ct.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!base) return "--";
  if (base.includes("json")) return "json";
  if (base.includes("html")) return "html";
  if (base.includes("javascript") || base.includes("ecmascript")) return "js";
  if (base.includes("css")) return "css";
  if (base.includes("xml") || base.includes("svg")) return "xml";
  if (base.includes("event-stream")) return "sse";
  if (base.startsWith("image/")) return base.slice(6) || "img";
  if (base.startsWith("text/")) return base.slice(5) || "text";
  const slash = base.indexOf("/");
  return slash >= 0 ? base.slice(slash + 1) : base;
}

export function statusTone(status: number, state: string): "success" | "warning" | "destructive" | "neutral" {
  if (state === "error" || status >= 400) return "destructive";
  if (status >= 300) return "warning";
  if (status >= 200 && status < 300) return "success";
  return "neutral";
}

export function statusTextColor(status: number, state: string, dark: boolean): string {
  if (state === "error" || status >= 500 || status >= 400) {
    return dark ? "#FF6961" : "#C92A22";
  }
  if (status >= 300) return dark ? "#FF9F0A" : "#C96400";
  if (status >= 200 && status < 300) return dark ? "#30D158" : "#248A3D";
  return dark ? "#98989D" : "#5C5C62";
}

export function protocolTone(proto: string): "primary" | "success" | "warning" | "neutral" {
  if (proto === "WS" || proto === "SSE" || proto === "H3") return "primary";
  if (proto === "H3->H2" || proto === "H2") return "success";
  if (proto === "TUNNEL") return "warning";
  return "neutral";
}

export function methodColor(method: string, dark: boolean): string {
  switch (method.toUpperCase()) {
    case "GET":
      return dark ? "#30D158" : "#248A3D";
    case "POST":
      return dark ? "#0A84FF" : "#007AFF";
    case "PUT":
    case "PATCH":
      return dark ? "#FF9F0A" : "#C96400";
    case "DELETE":
      return dark ? "#FF6961" : "#C92A22";
    default:
      return dark ? "#98989D" : "#5C5C62";
  }
}

export function formatClock(ms: number): string {
  if (!ms) return "--:--:--";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function detectBodyLanguage(
  contentType: string,
  text: string,
  hasPrettyJson: boolean,
  mode: BodyViewMode,
): { lang: string | null; badge: string } {
  if (mode === "hex") return { lang: null, badge: "HEX" };
  const ct = contentType.toLowerCase();
  if (hasPrettyJson || ct.includes("json")) return { lang: "json", badge: "JSON" };
  if (ct.includes("html")) return { lang: "html", badge: "HTML" };
  if (ct.includes("xml") || ct.includes("svg")) return { lang: "xml", badge: "XML" };
  if (ct.includes("javascript") || ct.includes("ecmascript") || ct.includes("typescript")) {
    return { lang: "javascript", badge: "JS" };
  }
  if (ct.includes("css")) return { lang: "css", badge: "CSS" };
  const trimmed = text.trimStart().toLowerCase();
  if (trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html")) {
    return { lang: "html", badge: "HTML" };
  }
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<svg")) {
    return { lang: "xml", badge: "XML" };
  }
  return { lang: null, badge: "TEXT" };
}

export function toggleColumnSort(current: DataTableSort, col: DataTableColumn): DataTableSort {
  if (current.key === col.key) {
    return {
      key: col.key,
      direction: current.direction === "descending" ? "ascending" : "descending",
    };
  }
  return {
    key: col.key,
    direction:
      col.key === "id" || col.key === "size" || col.key === "time"
        ? "descending"
        : "ascending",
  };
}

export function aggregateSseText(detail: CaptureFlowDetail): string {
  if (detail.sseEvents.length === 0) return "";
  const chunks: string[] = [];
  for (const ev of detail.sseEvents) {
    const raw = ev.data.trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
      const delta = choices?.[0]?.delta as Record<string, unknown> | undefined;
      if (typeof delta?.content === "string") {
        chunks.push(delta.content);
        continue;
      }
      if (typeof parsed.delta === "string") {
        chunks.push(parsed.delta);
        continue;
      }
      if (typeof parsed.text === "string") {
        chunks.push(parsed.text);
        continue;
      }
    } catch {
      // Plain non-JSON SSE event
    }
    chunks.push(raw);
  }
  return chunks.join("");
}
