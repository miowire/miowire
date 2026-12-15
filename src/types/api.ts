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
export type ApiRequestTabId = "params" | "body" | "headers" | "auth" | "scripts" | "settings";
export type ApiResponseTabId = "body" | "headers" | "cookies" | "tests" | "timing";
export type ApiSplitAxis = "horizontal" | "vertical";
export type ApiSidebarSection = "collections" | "history";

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

export interface ApiRequestOptions {
  timeoutMs: number;
  followRedirects: boolean;
  verifyTls: boolean;
}

export interface ApiRequestDraft {
  name: string;
  method: ApiHttpMethod;
  url: string;
  params: ApiKeyValueRow[];
  headers: ApiKeyValueRow[];
  auth: ApiAuthConfig;
  body: ApiBodyConfig;
  preScript: string;
  postScript: string;
  options: ApiRequestOptions;
}

export interface ApiCollectionFolder {
  id: string;
  name: string;
  parentId: string | null;
  expanded: boolean;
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

export interface ApiHistoryEntryItem {
  id: string;
  timestampMs: number;
  method: ApiHttpMethod;
  url: string;
  status: number;
  durationMs: number;
  ok: boolean;
  draft: ApiRequestDraft;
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
}
