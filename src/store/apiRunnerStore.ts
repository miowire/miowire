import { ApiRunner, type ApiRunResult, type ApiScriptAssertion, type ApiScriptLog } from "miowire-native";
import { signal } from "nsh";
import type { ApiHttpMethod, ApiSavedRequest } from "../types/api";
import { evaluateDeclarativeExtractions } from "./apiJsonTools";
import { cloneRequestDraft, nextApiId } from "./apiParsers";
import {
  apiEnvironments,
  apiFolders,
  apiHistory,
  apiRecordToCapture,
  apiSavedRequests,
  applyVarPatchesToStore,
  buildExecutionPayload,
  getEnvMap,
  getGlobalsMap,
  openSavedRequestInTab,
  storeResponseCookies,
  upsertRuntimeVar,
} from "./apiStore";
import { refreshCaptureFlowsNow } from "./captureStore";
import { switchAppMode } from "./miowireStore";

export interface CollectionRunConfig {
  folderId: string | null;
  requestIds?: string[];
  iterations: number;
  delayMs: number;
  stopOnError: boolean;
}

export interface CollectionRunItemResult {
  itemId: string;
  iteration: number;
  orderIndex: number;
  requestId: string;
  folderId: string | null;
  name: string;
  method: ApiHttpMethod;
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  durationMs: number;
  assertions: ApiScriptAssertion[];
  consoleLogs: ApiScriptLog[];
  responsePreview: string;
  error: string | null;
}

export interface CollectionRunSession {
  runId: string;
  targetLabel: string;
  folderId: string | null;
  running: boolean;
  cancelled: boolean;
  startedAtMs: number;
  finishedAtMs: number | null;
  iterations: number;
  delayMs: number;
  stopOnError: boolean;
  totalPlanned: number;
  completedCount: number;
  passedRequests: number;
  failedRequests: number;
  passedAssertions: number;
  failedAssertions: number;
  items: CollectionRunItemResult[];
}

export const apiRunnerOpen = signal<boolean>(false);
export const apiRunnerTargetFolderId = signal<string | null>(null);
export const apiRunnerSelectedReqIds = signal<string[]>([]);
export const apiRunnerIterations = signal<number>(1);
export const apiRunnerDelayMs = signal<number>(0);
export const apiRunnerStopOnError = signal<boolean>(false);
export const apiRunnerSession = signal<CollectionRunSession | null>(null);
export const apiRunnerSelectedItemId = signal<string | null>(null);

let activeRunCancelRequested = false;
let activeRequestToken: string | null = null;

function collectOrderedRequests(folderId: string | null): ApiSavedRequest[] {
  const folders = apiFolders();
  const requests = apiSavedRequests();
  const ordered: ApiSavedRequest[] = [];

  if (folderId === null) {
    const folderSet = new Set(folders.map((f) => f.id));
    const visit = (fid: string) => {
      for (const req of requests) {
        if (req.folderId === fid && req.draft.method !== "WS") ordered.push(req);
      }
      for (const child of folders) {
        if (child.parentId === fid) visit(child.id);
      }
    };
    for (const f of folders) {
      if (!f.parentId || !folderSet.has(f.parentId)) visit(f.id);
    }
    for (const req of requests) {
      if ((!req.folderId || !folderSet.has(req.folderId)) && req.draft.method !== "WS") {
        ordered.push(req);
      }
    }
    return ordered;
  }

  const visitSub = (fid: string) => {
    for (const req of requests) {
      if (req.folderId === fid && req.draft.method !== "WS") ordered.push(req);
    }
    for (const child of folders) {
      if (child.parentId === fid) visitSub(child.id);
    }
  };
  visitSub(folderId);
  return ordered;
}

export function listRunnerCandidateRequests(folderId: string | null): ApiSavedRequest[] {
  return collectOrderedRequests(folderId);
}

export function openCollectionRunner(folderId: string | null): void {
  const candidates = collectOrderedRequests(folderId);
  apiRunnerTargetFolderId.set(folderId);
  apiRunnerSelectedReqIds.set(candidates.map((r) => r.id));
  apiRunnerOpen.set(true);
  switchAppMode("api");
}

function getRunnerTargetLabel(folderId: string | null): string {
  if (!folderId) return "全部接口集合";
  const folder = apiFolders().find((f) => f.id === folderId);
  return folder ? `目录 · ${folder.name}` : "指定目录";
}

function formatResultPreview(res: ApiRunResult): string {
  const raw = res.responseBody.prettyJson || res.responseBody.text || "";
  if (raw.length <= 16 * 1024) return raw;
  return `${raw.slice(0, 16 * 1024)}\n…[truncated ${raw.length} chars]`;
}

export function cancelCollectionRun(): void {
  activeRunCancelRequested = true;
  if (activeRequestToken) {
    try {
      ApiRunner.cancelRequest(activeRequestToken);
    } catch {
      // Ignore in mocked runtimes
    }
  }
}

export async function startCollectionRun(
  override?: Partial<CollectionRunConfig>,
): Promise<CollectionRunSession> {
  if (apiRunnerSession()?.running) {
    return apiRunnerSession()!;
  }

  const folderId = override?.folderId !== undefined ? override.folderId : apiRunnerTargetFolderId();
  const iterations = Math.max(1, Math.min(20, Math.round(override?.iterations ?? apiRunnerIterations())));
  const delayMs = Math.max(0, Math.min(10000, Math.round(override?.delayMs ?? apiRunnerDelayMs())));
  const stopOnError = override?.stopOnError ?? apiRunnerStopOnError();

  const allRequests = apiSavedRequests();
  let queue: ApiSavedRequest[];
  if (Array.isArray(override?.requestIds) && override.requestIds.length > 0) {
    const byId = new Map(allRequests.map((r) => [r.id, r]));
    queue = override.requestIds
      .map((id) => byId.get(id))
      .filter((r): r is ApiSavedRequest => Boolean(r && r.draft.method !== "WS"));
  } else {
    const selectedSet = new Set(apiRunnerSelectedReqIds());
    const candidates = collectOrderedRequests(folderId);
    queue = selectedSet.size > 0 ? candidates.filter((r) => selectedSet.has(r.id)) : candidates;
  }

  activeRunCancelRequested = false;
  activeRequestToken = null;

  const initial: CollectionRunSession = {
    runId: nextApiId("batch"),
    targetLabel: getRunnerTargetLabel(folderId),
    folderId,
    running: true,
    cancelled: false,
    startedAtMs: Date.now(),
    finishedAtMs: null,
    iterations,
    delayMs,
    stopOnError,
    totalPlanned: queue.length * iterations,
    completedCount: 0,
    passedRequests: 0,
    failedRequests: 0,
    passedAssertions: 0,
    failedAssertions: 0,
    items: [],
  };
  apiRunnerSession.set(initial);
  apiRunnerSelectedItemId.set(null);

  let passedReq = 0;
  let failedReq = 0;
  let passedAssert = 0;
  let failedAssert = 0;
  const items: CollectionRunItemResult[] = [];
  let order = 0;

  outer: for (let iter = 1; iter <= iterations; iter++) {
    for (const saved of queue) {
      if (activeRunCancelRequested) break outer;
      order++;
      const token = nextApiId("run");
      activeRequestToken = token;
      const envMap = getEnvMap();
      const globalsMap = getGlobalsMap();
      const payload = buildExecutionPayload(saved.draft, token, envMap, globalsMap, saved.folderId);

      let itemResult: CollectionRunItemResult;
      try {
        const res = await ApiRunner.executeRequest(payload);
        activeRequestToken = null;

        applyVarPatchesToStore(res.envUpdates, res.globalUpdates);
        for (const ext of evaluateDeclarativeExtractions(saved.draft.extractions, res)) {
          if (ext.value !== null) {
            upsertRuntimeVar(ext.variableKey, ext.value, `批量运行提取 (${ext.expression})`);
          }
        }
        if (res.finalUrl && res.responseHeaders.length > 0) {
          storeResponseCookies(res.finalUrl, res.responseHeaders);
        }
        if (apiRecordToCapture() && res.captureFlowId !== null && res.captureFlowId !== undefined) {
          refreshCaptureFlowsNow(true);
        }

        const snap = {
          id: nextApiId("snap"),
          timestampMs: Date.now(),
          result: res,
        };
        apiHistory.update((list) => [
          {
            id: nextApiId("hist"),
            timestampMs: snap.timestampMs,
            method: saved.draft.method,
            url: res.finalUrl || saved.draft.url,
            status: res.status,
            durationMs: res.timing.totalMs,
            ok: res.ok,
            draft: cloneRequestDraft(saved.draft),
            responseSnapshot: snap,
          },
          ...list.slice(0, 59),
        ]);

        const reqPassedAssertions = res.assertions.filter((a) => a.passed).length;
        const reqFailedAssertions = res.assertions.filter((a) => !a.passed).length;
        passedAssert += reqPassedAssertions;
        failedAssert += reqFailedAssertions;

        const reqOk = res.ok && reqFailedAssertions === 0 && !activeRunCancelRequested;
        if (reqOk) passedReq++;
        else failedReq++;

        itemResult = {
          itemId: nextApiId("runitem"),
          iteration: iter,
          orderIndex: order,
          requestId: saved.id,
          folderId: saved.folderId,
          name: saved.draft.name,
          method: saved.draft.method,
          url: res.finalUrl || saved.draft.url,
          status: res.status,
          statusText: res.statusText,
          ok: reqOk,
          durationMs: res.timing.totalMs,
          assertions: res.assertions,
          consoleLogs: res.consoleLogs,
          responsePreview: formatResultPreview(res),
          error: res.error ?? (reqFailedAssertions > 0 ? `${reqFailedAssertions} 项断言未通过` : null),
        };
      } catch (err) {
        activeRequestToken = null;
        failedReq++;
        const msg = err instanceof Error ? err.message : String(err);
        itemResult = {
          itemId: nextApiId("runitem"),
          iteration: iter,
          orderIndex: order,
          requestId: saved.id,
          folderId: saved.folderId,
          name: saved.draft.name,
          method: saved.draft.method,
          url: saved.draft.url,
          status: 0,
          statusText: "ERROR",
          ok: false,
          durationMs: 0,
          assertions: [],
          consoleLogs: [],
          responsePreview: "",
          error: msg,
        };
      }

      items.push(itemResult);
      if (!apiRunnerSelectedItemId()) {
        apiRunnerSelectedItemId.set(itemResult.itemId);
      }

      apiRunnerSession.set({
        ...initial,
        running: true,
        completedCount: items.length,
        passedRequests: passedReq,
        failedRequests: failedReq,
        passedAssertions: passedAssert,
        failedAssertions: failedAssert,
        items: [...items],
      });

      if (stopOnError && !itemResult.ok) {
        break outer;
      }
      if (delayMs > 0 && !activeRunCancelRequested && items.length < initial.totalPlanned) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  const finalSession: CollectionRunSession = {
    ...initial,
    running: false,
    cancelled: activeRunCancelRequested,
    finishedAtMs: Date.now(),
    completedCount: items.length,
    passedRequests: passedReq,
    failedRequests: failedReq,
    passedAssertions: passedAssert,
    failedAssertions: failedAssert,
    items,
  };
  apiRunnerSession.set(finalSession);
  return finalSession;
}

export function openRunnerItemInTab(item: CollectionRunItemResult): void {
  openSavedRequestInTab(item.requestId);
  apiRunnerOpen.set(false);
}

export function buildCollectionRunReport(
  session: CollectionRunSession,
  format: "json" | "markdown",
): string {
  if (format === "json") {
    return JSON.stringify(
      {
        runId: session.runId,
        target: session.targetLabel,
        iterations: session.iterations,
        startedAt: new Date(session.startedAtMs).toISOString(),
        finishedAt: session.finishedAtMs ? new Date(session.finishedAtMs).toISOString() : null,
        summary: {
          totalPlanned: session.totalPlanned,
          completed: session.completedCount,
          passedRequests: session.passedRequests,
          failedRequests: session.failedRequests,
          passedAssertions: session.passedAssertions,
          failedAssertions: session.failedAssertions,
        },
        items: session.items,
      },
      null,
      2,
    );
  }

  const envName = apiEnvironments().find((e) => e.id)?.name ?? "当前环境";
  const lines: string[] = [
    `# MioWire 批量集合测试报告 (${session.targetLabel})`,
    "",
    `- **执行轮次**: ${session.iterations} 轮 · 共完成 ${session.completedCount}/${session.totalPlanned} 次请求`,
    `- **接口通过**: ${session.passedRequests} 通过 / ${session.failedRequests} 失败`,
    `- **断言统计**: ${session.passedAssertions} 通过 / ${session.failedAssertions} 失败`,
    `- **环境上下文**: ${envName}`,
    "",
    "| # | 轮次 | 接口名称 | 方法 | 状态码 | 耗时 | 断言 | 结果 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const item of session.items) {
    const passCnt = item.assertions.filter((a) => a.passed).length;
    const totalA = item.assertions.length;
    const assertStr = totalA > 0 ? `${passCnt}/${totalA}` : "—";
    lines.push(
      `| ${item.orderIndex} | #${item.iteration} | ${item.name} | ${item.method} | ${item.status || "ERR"} | ${item.durationMs}ms | ${assertStr} | ${item.ok ? "PASS" : "FAIL"} |`,
    );
  }
  return lines.join("\n");
}
