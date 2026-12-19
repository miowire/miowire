import type { ApiRunResult, ApiWsSessionView } from "miowire-native";

export type ApiHttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS"
  | "WS";

export type ApiAuthType = "none" | "bearer" | "basic" | "apikey";
export type ApiBodyMode = "none" | "json" | "urlencoded" | "multipart" | "raw";
export type ApiRequestTabId =
  | "params"
  | "body"
  | "headers"
  | "auth"
  | "assert"
  | "scripts"
  | "docs"
  | "settings";
export type ApiResponseTabId = "body" | "headers" | "cookies" | "wire" | "tests" | "timing";
export type ApiResponseViewMode = "pretty" | "tree" | "raw" | "hex" | "preview";
export type ApiSplitAxis = "horizontal" | "vertical";
export type ApiSidebarSection = "collections" | "history";
export type ApiEnvColor = "green" | "blue" | "orange" | "red" | "purple" | "cyan";

export type ApiAssertionTarget = "status" | "jsonpath" | "header" | "body" | "durationMs";
export type ApiAssertionOp = "eq" | "neq" | "contains" | "lt" | "gt" | "exists" | "notEmpty";

export interface ApiAssertionRule {
  id: string;
  enabled: boolean;
  name: string;
  target: ApiAssertionTarget;
  expression: string;
  op: ApiAssertionOp;
  expected: string;
}

export interface ApiAssertionEvalResult {
  id: string;
  name: string;
  passed: boolean;
  actualPreview: string;
  expectedPreview: string;
  error?: string;
}

export type ApiExtractSource = "jsonpath" | "header" | "cookie";

export interface ApiExtractionRule {
  id: string;
  enabled: boolean;
  variableKey: string;
  source: ApiExtractSource;
  expression: string;
}

export interface ApiExtractionEvalResult {
  id: string;
  variableKey: string;
  expression: string;
  value: string | null;
}

export interface ApiRuntimeVarEntry {
  key: string;
  value: string;
  secret: boolean;
  updatedAt: number;
  sourceLabel?: string;
}

export interface ApiKeyValueRow {
  id: string;
  enabled: boolean;
  key: string;
  value: string;
  description?: string;
}

export interface ApiAuthConfig {
  type: ApiAuthType;
  bearerToken: string;
  basicUsername: string;
  basicPassword: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyIn: "header" | "query";
}

export interface ApiBodyConfig {
  mode: ApiBodyMode;
  rawText: string;
  formRows: ApiKeyValueRow[];
}

export type ApiHttpVersion = "auto" | "http1" | "http2" | "http3";

export interface ApiRequestOptions {
  timeoutMs: number;
  followRedirects: boolean;
  verifyTls: boolean;
  httpVersion?: ApiHttpVersion;
}

export interface ApiRequestDraft {
  name: string;
  method: ApiHttpMethod;
  url: string;
  docs: string;
  pathParams: ApiKeyValueRow[];
  params: ApiKeyValueRow[];
  headers: ApiKeyValueRow[];
  auth: ApiAuthConfig;
  body: ApiBodyConfig;
  assertions: ApiAssertionRule[];
  extractions: ApiExtractionRule[];
  preScript: string;
  postScript: string;
  options: ApiRequestOptions;
}

export interface ApiCollectionFolder {
  id: string;
  name: string;
  parentId: string | null;
  expanded: boolean;
  preScript?: string;
  postScript?: string;
}

export interface ApiSavedRequest {
  id: string;
  folderId: string | null;
  updatedAt: number;
  draft: ApiRequestDraft;
}

export interface ApiEnvVarRow {
  id: string;
  enabled: boolean;
  key: string;
  value: string;
  secret: boolean;
}

export interface ApiEnvironment {
  id: string;
  name: string;
  color?: ApiEnvColor;
  isProduction?: boolean;
  variables: ApiEnvVarRow[];
}

export interface ApiCookieEntry {
  id: string;
  domain: string;
  name: string;
  value: string;
  path: string;
  updatedAt: number;
}

export interface ApiResponseSnapshot {
  id: string;
  timestampMs: number;
  result: ApiRunResult;
}

export interface ApiHistoryEntryItem {
  id: string;
  timestampMs: number;
  method: ApiHttpMethod;
  url: string;
  status: number;
  durationMs: number;
  ok: boolean;
  draft: ApiRequestDraft;
  responseSnapshot?: ApiResponseSnapshot | null;
}

export interface ApiTabItem {
  tabId: string;
  savedId: string | null;
  dirty: boolean;
  sending: boolean;
  requestToken: string | null;
  wsSessionId: string | null;
  wsView: ApiWsSessionView | null;
  draft: ApiRequestDraft;
  response: ApiRunResult | null;
  respBodyMode: ApiResponseViewMode;
  scriptPhase: "pre" | "post";
  responseCollapsed: boolean;
  recentResponses: ApiResponseSnapshot[];
}
