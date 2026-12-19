import { ApiRunner, CaptureProxy } from "miowire-native";
import { switchAppMode } from "../miowireStore";
import {
  apiRunnerOpen,
  apiRunnerSelectedReqIds,
  apiRunnerTargetFolderId,
  listRunnerCandidateRequests,
  startCollectionRun,
} from "../apiRunnerStore";
import {
  apiActiveEnvId,
  apiEnvironments,
  apiFolderScriptDialogOpen,
  apiFolders,
  apiGlobalVars,
  apiHistory,
  apiSavedRequests,
  apiTabs,
  clearAllApiCookies,
  clearAllRuntimeVars,
  clearApiHistory,
  closeApiTab,
  createApiEnvironment,
  createApiFolder,
  deleteApiEnvironment,
  deleteApiFolder,
  deleteSavedApiRequest,
  executeDraftHeadless,
  expandAncestorsOfFolder,
  getApiWorkspaceAiSummary,
  importPostmanEnvironmentIntoStore,
  moveApiTreeNode,
  openFolderScriptDialog,
  renameApiFolder,
  saveApiRequestFromAi,
  setActiveApiEnv,
  toggleApiFolderExpanded,
  updateApiFolderScripts,
  updateEnvironmentMeta,
  updateEnvironmentVariables,
} from "../apiStore";
import {
  cloneRequestDraft,
  createDefaultAuth,
  createDefaultBody,
  createDefaultRequestDraft,
  createEmptyKvRow,
  generateCodeSnippet,
  nextApiId,
  normalizeHttpMethodInput,
  parseQueryRowsFromUrl,
  syncPathParamRows,
} from "../apiParsers";
import { evaluateDeclarativeAssertions } from "../apiJsonTools";
import type {
  ApiAuthConfig,
  ApiEnvColor,
  ApiRequestDraft,
  ApiRequestOptions,
} from "../../types/api";
import {
  aiRedactCaptureSecrets,
  asOptBool,
  asOptNum,
  asOptString,
  asOptStringArray,
  assertValidJsScript,
  buildApiEnvAndGlobalsMaps,
  CapabilityError,
  formatBodyForAi,
  hasAnyKey,
  type JsonObj,
  parseAssertionsInput,
  parseEnvVarsInput,
  parseExtractionsInput,
  parseHeadersInput,
  parseKvRowsInput,
  type PreflightDraft,
  redactUrlQueryParams,
} from "./helpers";

const NOT_HANDLED = Symbol("not_handled");

export async function dispatchApiTool(
  tool: string,
  args: JsonObj,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  const exec = async (): Promise<unknown> => {
  switch (tool) {
    case "list_api_collections": {
      const folderId = asOptString(args, "folder_id", "folderId");
      const summary = getApiWorkspaceAiSummary();
      if (folderId) {
        return {
          ...summary,
          requests: summary.requests.filter((r) => r.folderId === folderId),
        };
      }
      return summary;
    }

    case "save_api_request": {
      const headers = parseHeadersInput(args.headers);
      const preScript = asOptString(args, "pre_script", "preScript");
      const postScript = asOptString(args, "post_script", "postScript");
      assertValidJsScript(preScript, "前置脚本");
      assertValidJsScript(postScript, "后置脚本");
      const rawCaptureId = asOptNum(args, "from_capture_flow_id", "fromCaptureFlowId");
      const hasFolderId = hasAnyKey(args, ["folder_id", "folderId"]);
      const rawFolderId = args.folder_id ?? args.folderId;
      const folderId = !hasFolderId
        ? undefined
        : rawFolderId === null
          ? null
          : typeof rawFolderId === "string"
            ? rawFolderId
            : undefined;
      return saveApiRequestFromAi({
        requestId: asOptString(args, "request_id", "requestId"),
        fromCaptureFlowId: rawCaptureId !== undefined ? Math.round(rawCaptureId) : undefined,
        name: asOptString(args, "name"),
        folderId,
        folderName: asOptString(args, "folder_name", "folderName"),
        method: asOptString(args, "method"),
        url: asOptString(args, "url"),
        headers,
        body: asOptString(args, "body"),
        bodyMode: asOptString(args, "body_mode", "bodyMode"),
        auth:
          args.auth && typeof args.auth === "object" && !Array.isArray(args.auth)
            ? (args.auth as Partial<ApiAuthConfig>)
            : undefined,
        assertions: parseAssertionsInput(args.assertions),
        extractions: parseExtractionsInput(args.extractions),
        options:
          args.options && typeof args.options === "object" && !Array.isArray(args.options)
            ? (args.options as Partial<ApiRequestOptions>)
            : undefined,
        docs: asOptString(args, "docs"),
        preScript,
        postScript,
        curl: asOptString(args, "curl"),
        openapiJson: asOptString(args, "openapi_json", "openapiJson"),
        openInUi: asOptBool(args, "open_in_ui", "openInUi"),
      });
    }

    case "run_api_request": {
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const reqName = asOptString(args, "name")?.trim();
      let saved = reqId ? apiSavedRequests().find((r) => r.id === reqId) : undefined;
      if (!saved && reqName) {
        const lc = reqName.toLowerCase();
        saved = apiSavedRequests().find((r) => r.draft.name.toLowerCase() === lc);
      }
      if ((reqId || reqName) && !saved && !asOptString(args, "url")?.trim()) {
        throw new CapabilityError(404, "resource_not_found", "未找到指定的已保存接口");
      }

      const draft = saved ? cloneRequestDraft(saved.draft) : createDefaultRequestDraft();
      const methodOv = asOptString(args, "method")?.trim();
      const urlOv = asOptString(args, "url")?.trim();
      const paramsOv = parseKvRowsInput(args.params);
      const headersOv = parseHeadersInput(args.headers);
      const bodyOv = asOptString(args, "body");
      const bodyModeOv = asOptString(args, "body_mode", "bodyMode");
      const preOv = asOptString(args, "pre_script", "preScript");
      const postOv = asOptString(args, "post_script", "postScript");
      assertValidJsScript(preOv, "前置脚本");
      assertValidJsScript(postOv, "后置脚本");
      const assertionsOv = parseAssertionsInput(args.assertions);
      const extractionsOv = parseExtractionsInput(args.extractions);
      const timeoutOv = asOptNum(args, "timeout_ms", "timeoutMs");
      const followOv = asOptBool(args, "follow_redirects", "followRedirects");
      const verifyTlsOv = asOptBool(args, "verify_tls", "verifyTls");
      const httpVerOv = asOptString(args, "http_version", "httpVersion")?.trim().toLowerCase();
      const openInUi = asOptBool(args, "open_in_ui", "openInUi") ?? false;

      if (methodOv) draft.method = normalizeHttpMethodInput(methodOv);
      if (urlOv !== undefined) {
        draft.url = urlOv;
        draft.params = parseQueryRowsFromUrl(urlOv);
        draft.pathParams = syncPathParamRows(urlOv, draft.pathParams);
      }
      if (paramsOv) {
        draft.params = paramsOv.map((p) => createEmptyKvRow(p.name, p.value));
      }
      if (headersOv) {
        draft.headers = headersOv.map((h) => createEmptyKvRow(h.name, h.value));
      }
      if (bodyOv !== undefined) {
        const mode =
          (bodyModeOv as ApiRequestDraft["body"]["mode"]) ??
          (bodyOv.trim().startsWith("{") || bodyOv.trim().startsWith("[") ? "json" : "raw");
        draft.body = createDefaultBody(mode, bodyOv);
      } else if (bodyModeOv) {
        draft.body = { ...draft.body, mode: bodyModeOv as ApiRequestDraft["body"]["mode"] };
      }
      if (args.auth && typeof args.auth === "object" && !Array.isArray(args.auth)) {
        draft.auth = { ...createDefaultAuth(), ...draft.auth, ...(args.auth as Partial<ApiAuthConfig>) };
      }
      if (assertionsOv) {
        draft.assertions = assertionsOv.map((a, idx) => ({
          id: a.id || nextApiId("asrt"),
          enabled: a.enabled ?? true,
          name: a.name || `断言 ${idx + 1}`,
          target: a.target ?? "status",
          expression: a.expression ?? "",
          op: a.op ?? "eq",
          expected: a.expected ?? "",
        }));
      }
      if (extractionsOv) {
        draft.extractions = extractionsOv.map((e) => ({
          id: e.id || nextApiId("ext"),
          enabled: e.enabled ?? true,
          variableKey: e.variableKey ?? "",
          source: e.source ?? "jsonpath",
          expression: e.expression ?? "",
        }));
      }
      if (preOv !== undefined) draft.preScript = preOv;
      if (postOv !== undefined) draft.postScript = postOv;
      if (timeoutOv !== undefined) draft.options.timeoutMs = Math.max(500, Math.round(timeoutOv));
      if (followOv !== undefined) draft.options.followRedirects = followOv;
      if (verifyTlsOv !== undefined) draft.options.verifyTls = verifyTlsOv;
      if (httpVerOv !== undefined) {
        if (httpVerOv === "auto" || httpVerOv === "http1" || httpVerOv === "http2" || httpVerOv === "http3") {
          draft.options.httpVersion = httpVerOv;
        } else {
          throw new CapabilityError(400, "validation_error", "`http_version` 仅支持 auto | http1 | http2 | http3");
        }
      }

      if (!draft.url.trim()) {
        throw new CapabilityError(400, "validation_error", "请提供已保存接口 `request_id`/`name` 或请求 `url`");
      }

      const res = await executeDraftHeadless(draft, saved?.folderId, {
        savedId: saved?.id ?? null,
        showInUi: openInUi,
      });
      const declarative = evaluateDeclarativeAssertions(draft.assertions, res);
      const mergedAssertions = [
        ...declarative.map((d) => ({
          name: d.name,
          passed: d.passed,
          error: d.error ?? (d.passed ? null : `${d.actualPreview} != ${d.expectedPreview}`),
        })),
        ...res.assertions,
      ];
      const redact = aiRedactCaptureSecrets();
      return {
        ok: res.ok,
        phase: res.phase,
        status: res.status,
        statusText: res.statusText,
        protocol: res.protocol,
        finalUrl: redact ? redactUrlQueryParams(res.finalUrl) : res.finalUrl,
        timing: res.timing,
        assertions: mergedAssertions,
        consoleLogs: res.consoleLogs,
        envUpdates: res.envUpdates,
        unresolvedVars: res.unresolvedVars,
        captureFlowId: res.captureFlowId ?? null,
        error: res.error ?? null,
        responseBody: formatBodyForAi(res.responseBody, 16384),
      };
    }

    case "manage_api_folder": {
      const action = asOptString(args, "action") ?? "list";
      if (asOptBool(args, "open_in_ui", "openInUi")) switchAppMode("api");

      if (action === "list") {
        return { folders: getApiWorkspaceAiSummary().folders };
      }

      const preScript = asOptString(args, "pre_script", "preScript");
      const postScript = asOptString(args, "post_script", "postScript");
      assertValidJsScript(preScript, "目录前置脚本");
      assertValidJsScript(postScript, "目录后置脚本");

      if (action === "create") {
        const name = asOptString(args, "name")?.trim();
        if (!name) throw new CapabilityError(400, "validation_error", "创建目录需提供 `name`");
        const parentId = asOptString(args, "parent_id", "parentId")?.trim() || null;
        if (parentId && !apiFolders().some((f) => f.id === parentId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到父目录 ${parentId}`);
        }
        const created = createApiFolder(name, parentId);
        return { ok: true, folder: created, folder_id: created.id };
      }

      const folderId = asOptString(args, "folder_id", "folderId")?.trim();
      if (!folderId) throw new CapabilityError(400, "validation_error", "缺少目录 ID `folder_id`");
      const target = apiFolders().find((f) => f.id === folderId);
      if (!target) throw new CapabilityError(404, "resource_not_found", `未找到目录 ${folderId}`);

      if (action === "rename") {
        const name = asOptString(args, "name")?.trim();
        if (!name) throw new CapabilityError(400, "validation_error", "重命名需提供 `name`");
        renameApiFolder(folderId, name);
        return { ok: true, folder: apiFolders().find((f) => f.id === folderId) };
      }
      if (action === "update_scripts") {
        updateApiFolderScripts(folderId, {
          ...(preScript !== undefined ? { preScript } : {}),
          ...(postScript !== undefined ? { postScript } : {}),
        });
        expandAncestorsOfFolder(folderId);
        return { ok: true, folder: apiFolders().find((f) => f.id === folderId) };
      }
      if (action === "move") {
        const rawParent = args.parent_id ?? args.parentId;
        const pos = (asOptString(args, "position") ?? "inside") as "inside" | "before" | "after";
        const ok =
          rawParent === null || rawParent === ""
            ? moveApiTreeNode({ kind: "folder", id: folderId }, { targetKind: "root" })
            : typeof rawParent === "string" && rawParent.trim()
              ? moveApiTreeNode(
                  { kind: "folder", id: folderId },
                  { targetKind: "folder", targetId: rawParent.trim(), position: pos },
                )
              : false;
        if (!ok) throw new CapabilityError(400, "validation_error", "无法移动目录（目标不存在或形成循环父子关系）");
        return { ok: true, folder: apiFolders().find((f) => f.id === folderId) };
      }
      if (action === "delete") {
        deleteApiFolder(folderId);
        return { ok: true, deleted_folder_id: folderId };
      }
      if (action === "toggle_expand") {
        const desired = asOptBool(args, "expanded");
        if (desired === undefined) {
          toggleApiFolderExpanded(folderId);
        } else if (target.expanded !== desired) {
          toggleApiFolderExpanded(folderId);
        }
        return { ok: true, folder: apiFolders().find((f) => f.id === folderId) };
      }
      if (action === "open_script_dialog") {
        switchAppMode("api");
        openFolderScriptDialog(folderId, "pre");
        return { ok: true, dialog_open: apiFolderScriptDialogOpen(), folder_id: folderId };
      }

      throw new CapabilityError(400, "validation_error", "`action` 不支持");
    }

    case "delete_api_request": {
      const action = asOptString(args, "action");
      if (action === "delete_request") {
        const reqId = asOptString(args, "request_id", "requestId")?.trim();
        if (!reqId) throw new CapabilityError(400, "validation_error", "缺少 `request_id`");
        if (!apiSavedRequests().some((r) => r.id === reqId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到已保存接口 ${reqId}`);
        }
        deleteSavedApiRequest(reqId);
        return { ok: true, action, deleted_request_id: reqId };
      }
      if (action === "close_tab") {
        const tabId = asOptString(args, "tab_id", "tabId")?.trim();
        if (!tabId) throw new CapabilityError(400, "validation_error", "缺少 `tab_id`");
        if (!apiTabs().some((t) => t.tabId === tabId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到标签页 ${tabId}`);
        }
        closeApiTab(tabId, true);
        return { ok: true, action, closed_tab_id: tabId, open_tabs_count: apiTabs().length };
      }
      if (action === "clear_history") {
        const cleared = clearApiHistory();
        return { ok: true, action, cleared_count: cleared, history_count: apiHistory().length };
      }
      throw new CapabilityError(400, "validation_error", "`action` 仅支持 delete_request | close_tab | clear_history");
    }

    case "manage_api_environment": {
      const action = asOptString(args, "action") ?? "list";
      if (action === "list") {
        const summary = getApiWorkspaceAiSummary();
        return {
          active_env_id: summary.active_env_id,
          active_env_name: summary.active_env_name,
          environments: summary.environments,
          global_vars: summary.global_vars,
          runtime_vars: summary.runtime_vars,
          cookies_count: summary.cookies_count,
        };
      }
      if (action === "set_active") {
        const rawEnvId = args.env_id ?? args.envId;
        if (rawEnvId === null || rawEnvId === "") {
          setActiveApiEnv(null);
          return { ok: true, active_env_id: null };
        }
        const envId = String(rawEnvId ?? "").trim();
        const found = apiEnvironments().find((e) => e.id === envId);
        if (!found) throw new CapabilityError(404, "resource_not_found", `未找到环境 ${envId}`);
        setActiveApiEnv(found.id);
        return { ok: true, active_env_id: found.id, active_env_name: found.name };
      }
      if (action === "upsert_env") {
        const envId = asOptString(args, "env_id", "envId")?.trim();
        const name = asOptString(args, "name")?.trim();
        const target =
          (envId ? apiEnvironments().find((e) => e.id === envId) : undefined) ??
          (name ? apiEnvironments().find((e) => e.name === name) : undefined);
        const activate = asOptBool(args, "activate") ?? true;

        let resolvedId: string;
        if (target) {
          resolvedId = target.id;
          const metaPatch: { name?: string; color?: ApiEnvColor; isProduction?: boolean } = {};
          if (name) metaPatch.name = name;
          const color = asOptString(args, "color") as ApiEnvColor | undefined;
          if (color) metaPatch.color = color;
          const isProd = asOptBool(args, "is_production", "isProduction");
          if (isProd !== undefined) metaPatch.isProduction = isProd;
          if (Object.keys(metaPatch).length > 0) updateEnvironmentMeta(resolvedId, metaPatch);
          if (args.variables !== undefined) {
            updateEnvironmentVariables(resolvedId, parseEnvVarsInput(args.variables, target.variables));
          }
          if (activate) setActiveApiEnv(resolvedId);
        } else {
          if (!name) throw new CapabilityError(400, "validation_error", "新建环境需要提供 `name`");
          const created = createApiEnvironment(name);
          resolvedId = created.id;
          const metaPatch: { color?: ApiEnvColor; isProduction?: boolean } = {};
          const color = asOptString(args, "color") as ApiEnvColor | undefined;
          if (color) metaPatch.color = color;
          const isProd = asOptBool(args, "is_production", "isProduction");
          if (isProd !== undefined) metaPatch.isProduction = isProd;
          if (Object.keys(metaPatch).length > 0) updateEnvironmentMeta(resolvedId, metaPatch);
          if (args.variables !== undefined) {
            updateEnvironmentVariables(resolvedId, parseEnvVarsInput(args.variables, []));
          }
          if (!activate) setActiveApiEnv(null);
        }
        return {
          ok: true,
          env_id: resolvedId,
          active_env_id: apiActiveEnvId(),
          environments: getApiWorkspaceAiSummary().environments,
        };
      }
      if (action === "delete_env") {
        const envId = asOptString(args, "env_id", "envId")?.trim();
        if (!envId) throw new CapabilityError(400, "validation_error", "缺少 `env_id`");
        if (!apiEnvironments().some((e) => e.id === envId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到环境 ${envId}`);
        }
        deleteApiEnvironment(envId);
        return { ok: true, deleted_env_id: envId, active_env_id: apiActiveEnvId() };
      }
      if (action === "import_postman_env") {
        const rawText = asOptString(args, "postman_env_json", "postmanEnvJson");
        if (!rawText?.trim()) throw new CapabilityError(400, "validation_error", "缺少 `postman_env_json`");
        const res = importPostmanEnvironmentIntoStore(rawText);
        if (!res.ok) throw new CapabilityError(400, "validation_error", res.message);
        return {
          ok: true,
          message: res.message,
          active_env_id: apiActiveEnvId(),
          environments: getApiWorkspaceAiSummary().environments,
        };
      }
      if (action === "set_global_vars") {
        if (args.variables === undefined) throw new CapabilityError(400, "validation_error", "缺少 `variables`");
        updateEnvironmentVariables("__globals__", parseEnvVarsInput(args.variables, apiGlobalVars()));
        return { ok: true, global_vars: getApiWorkspaceAiSummary().global_vars };
      }
      if (action === "clear_runtime_vars") {
        clearAllRuntimeVars();
        return { ok: true, runtime_vars: [] };
      }
      if (action === "clear_cookies") {
        clearAllApiCookies();
        return { ok: true, cookies_count: 0 };
      }
      throw new CapabilityError(400, "validation_error", "`action` 不支持");
    }

    case "validate_js_script": {
      const code = asOptString(args, "code");
      if (code === undefined) throw new CapabilityError(400, "validation_error", "缺少脚本代码 `code`");
      const kind = asOptString(args, "kind") ?? "api_post";
      const diag = code.trim() ? ApiRunner.validateScript(code) : null;
      const warnings: string[] = [];
      if (!diag && kind === "capture" && code.trim() && !/\bonRequest\b|\bonResponse\b/.test(code)) {
        warnings.push("抓包重写脚本通常需定义 `onRequest(ctx)` 或 `onResponse(ctx)` 钩子函数");
      }
      return {
        valid: !diag,
        kind,
        diagnostic: diag ? { line: diag.line + 1, column: diag.column + 1, message: diag.message } : null,
        warnings,
      };
    }

    case "generate_api_code": {
      const targetRaw = (asOptString(args, "target") ?? "curl") as "curl" | "fetch" | "python" | "rust";
      if (targetRaw !== "curl" && targetRaw !== "fetch" && targetRaw !== "python" && targetRaw !== "rust") {
        throw new CapabilityError(400, "validation_error", "`target` 仅支持 curl | fetch | python | rust");
      }
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const rawCaptureId = asOptNum(args, "from_capture_flow_id", "fromCaptureFlowId");
      let draft: ApiRequestDraft;
      if (reqId) {
        const saved = apiSavedRequests().find((r) => r.id === reqId);
        if (!saved) throw new CapabilityError(404, "resource_not_found", `未找到接口 ${reqId}`);
        draft = cloneRequestDraft(saved.draft);
      } else if (rawCaptureId !== undefined) {
        const flowId = Math.round(rawCaptureId);
        const detail = CaptureProxy.getFlowDetail(flowId);
        if (!detail) throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        const skip = new Set(["host", "content-length", "content-encoding", "proxy-connection", "connection", "keep-alive"]);
        const bodyRaw = detail.requestBody.prettyJson ?? detail.requestBody.text ?? "";
        draft = createDefaultRequestDraft({
          name: `${detail.summary.host}${detail.summary.path}`,
          method: normalizeHttpMethodInput(detail.summary.method || "GET"),
          url: detail.summary.url,
          params: parseQueryRowsFromUrl(detail.summary.url),
          headers: detail.requestHeaders
            .filter((h) => !skip.has(h.name.toLowerCase()) && !h.name.startsWith(":"))
            .map((h) => createEmptyKvRow(h.name, h.value)),
          body: bodyRaw.trim() ? createDefaultBody("json", bodyRaw) : createDefaultBody("none", ""),
        });
      } else {
        const url = asOptString(args, "url")?.trim();
        if (!url) throw new CapabilityError(400, "validation_error", "请提供 `request_id`、`from_capture_flow_id` 或 `url`");
        const headers = parseHeadersInput(args.headers);
        const bodyStr = asOptString(args, "body");
        const bodyMode = asOptString(args, "body_mode", "bodyMode") as ApiRequestDraft["body"]["mode"] | undefined;
        draft = createDefaultRequestDraft({
          method: normalizeHttpMethodInput(asOptString(args, "method") ?? "GET"),
          url,
          params: parseQueryRowsFromUrl(url),
          headers: headers ? headers.map((h) => createEmptyKvRow(h.name, h.value)) : [],
          body: bodyStr !== undefined ? createDefaultBody(bodyMode ?? (bodyStr.trim().startsWith("{") ? "json" : "raw"), bodyStr) : createDefaultBody("none", ""),
        });
      }
      const { envMap, globalsMap } = buildApiEnvAndGlobalsMaps(aiRedactCaptureSecrets());
      return {
        target: targetRaw,
        redacted: aiRedactCaptureSecrets(),
        code: generateCodeSnippet(draft, envMap, globalsMap, targetRaw),
      };
    }

    case "run_api_collection": {
      const folderId = asOptString(args, "folder_id", "folderId")?.trim() || null;
      if (folderId && !apiFolders().some((f) => f.id === folderId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到集合目录 ${folderId}`);
      }
      const reqIds = asOptStringArray(args, "request_ids", "requestIds");
      const iterations = Math.max(1, Math.min(20, Math.round(asOptNum(args, "iterations") ?? 1)));
      const delayMs = Math.max(0, Math.min(5000, Math.round(asOptNum(args, "delay_ms", "delayMs") ?? 0)));
      const stopOnError = asOptBool(args, "stop_on_error", "stopOnError") ?? false;
      const openInUi = asOptBool(args, "open_runner_in_ui", "openRunnerInUi") ?? false;

      if (openInUi) {
        switchAppMode("api");
        apiRunnerTargetFolderId.set(folderId);
        if (reqIds?.length) apiRunnerSelectedReqIds.set(reqIds);
        apiRunnerOpen.set(true);
      }

      const session = await startCollectionRun({
        folderId,
        requestIds: reqIds,
        iterations,
        delayMs,
        stopOnError,
      });
      return {
        run_id: session.runId,
        target: session.targetLabel,
        iterations: session.iterations,
        total_planned: session.totalPlanned,
        completed_count: session.completedCount,
        passed_requests: session.passedRequests,
        failed_requests: session.failedRequests,
        passed_assertions: session.passedAssertions,
        failed_assertions: session.failedAssertions,
        cancelled: session.cancelled,
        items: session.items.map((it) => ({
          iteration: it.iteration,
          order_index: it.orderIndex,
          request_id: it.requestId,
          name: it.name,
          method: it.method,
          url: aiRedactCaptureSecrets() ? redactUrlQueryParams(it.url) : it.url,
          status: it.status,
          ok: it.ok,
          duration_ms: it.durationMs,
          assertions: it.assertions,
          error: it.error,
        })),
      };
    }

    default:
      return NOT_HANDLED;
  }
  };
  const res = await exec();
  return res === NOT_HANDLED ? { handled: false } : { handled: true, value: res };
}

export function preflightApiTool(tool: string, args: JsonObj, ctx: PreflightDraft): boolean {
  const { wouldChange } = ctx;
  let mutating = ctx.mutating;
  let dangerous = ctx.dangerous;
  let handled = true;
  switch (tool) {
    case "list_api_collections":
      break;

    case "save_api_request": {
      mutating = true;
      parseHeadersInput(args.headers);
      assertValidJsScript(asOptString(args, "pre_script", "preScript"), "前置脚本");
      assertValidJsScript(asOptString(args, "post_script", "postScript"), "后置脚本");
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const rawCaptureId = asOptNum(args, "from_capture_flow_id", "fromCaptureFlowId");
      const url = asOptString(args, "url")?.trim();
      const curl = asOptString(args, "curl")?.trim();
      const oa = asOptString(args, "openapi_json", "openapiJson")?.trim();
      if (rawCaptureId !== undefined) {
        const flowId = Math.round(rawCaptureId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
      }
      if (!reqId && rawCaptureId === undefined && !url && !curl && !oa) {
        throw new CapabilityError(400, "validation_error", "请提供 `request_id`、`from_capture_flow_id`、`url`、`curl` 或 `openapi_json`");
      }
      wouldChange.push(
        curl
          ? "导入 cURL 到接口集合"
          : oa
            ? "导入 OpenAPI/Postman 集合"
            : rawCaptureId !== undefined
              ? `将抓包 #${Math.round(rawCaptureId)} 存为接口`
              : "保存接口请求",
      );
      break;
    }

    case "run_api_request": {
      mutating = true;
      parseHeadersInput(args.headers);
      assertValidJsScript(asOptString(args, "pre_script", "preScript"), "前置脚本");
      assertValidJsScript(asOptString(args, "post_script", "postScript"), "后置脚本");
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const name = asOptString(args, "name")?.trim();
      const url = asOptString(args, "url")?.trim();
      if (reqId || name) {
        const hit = apiSavedRequests().find(
          (r) => (reqId && r.id === reqId) || (name && r.draft.name.toLowerCase() === name.toLowerCase()),
        );
        if (!hit && !url) {
          throw new CapabilityError(404, "resource_not_found", "未找到指定接口，请提供有效 `request_id`/`name` 或 `url`");
        }
        wouldChange.push(`执行接口「${hit?.draft.name ?? name ?? reqId}」`);
      } else if (url) {
        wouldChange.push(`发送临时 API 请求 ${url}`);
      } else {
        throw new CapabilityError(400, "validation_error", "请提供 `request_id`/`name` 或 `url`");
      }
      break;
    }

    case "manage_api_folder": {
      const action = asOptString(args, "action") ?? "list";
      if (action === "list") break;
      mutating = true;
      assertValidJsScript(asOptString(args, "pre_script", "preScript"), "目录前置脚本");
      assertValidJsScript(asOptString(args, "post_script", "postScript"), "目录后置脚本");
      if (action === "create") {
        const name = asOptString(args, "name")?.trim();
        if (!name) throw new CapabilityError(400, "validation_error", "创建目录需提供 `name`");
        wouldChange.push(`创建接口目录「${name}」`);
        break;
      }
      const folderId = asOptString(args, "folder_id", "folderId")?.trim();
      if (!folderId) throw new CapabilityError(400, "validation_error", "缺少目录 ID `folder_id`");
      const target = apiFolders().find((f) => f.id === folderId);
      if (!target) throw new CapabilityError(404, "resource_not_found", `未找到目录 ${folderId}`);
      if (action === "delete") dangerous = true;
      wouldChange.push(`${action} 接口目录「${target.name}」`);
      break;
    }

    case "delete_api_request": {
      mutating = true;
      dangerous = true;
      const action = asOptString(args, "action");
      if (action === "delete_request") {
        const reqId = asOptString(args, "request_id", "requestId")?.trim();
        const found = reqId ? apiSavedRequests().find((r) => r.id === reqId) : undefined;
        if (!found) throw new CapabilityError(404, "resource_not_found", "未找到指定已保存接口");
        wouldChange.push(`删除接口「${found.draft.name}」`);
      } else if (action === "close_tab") {
        const tabId = asOptString(args, "tab_id", "tabId")?.trim();
        const found = tabId ? apiTabs().find((t) => t.tabId === tabId) : undefined;
        if (!found) throw new CapabilityError(404, "resource_not_found", "未找到指定标签页");
        wouldChange.push(`关闭接口标签页「${found.draft.name}」`);
      } else if (action === "clear_history") {
        wouldChange.push(`清空全部 ${apiHistory().length} 条接口历史记录`);
      } else {
        throw new CapabilityError(400, "validation_error", "`action` 仅支持 delete_request | close_tab | clear_history");
      }
      break;
    }

    case "manage_api_environment": {
      const action = asOptString(args, "action") ?? "list";
      if (action === "list") break;
      mutating = true;
      if (action === "delete_env") {
        dangerous = true;
        const envId = asOptString(args, "env_id", "envId")?.trim();
        const target = envId ? apiEnvironments().find((e) => e.id === envId) : undefined;
        if (!target) throw new CapabilityError(404, "resource_not_found", "未找到要删除的环境");
        wouldChange.push(`删除环境「${target.name}」`);
      } else {
        wouldChange.push(`更新 API 环境/变量 (${action})`);
      }
      break;
    }

    case "validate_js_script": {
      if (asOptString(args, "code") === undefined) {
        throw new CapabilityError(400, "validation_error", "缺少脚本代码 `code`");
      }
      break;
    }

    case "generate_api_code": {
      const reqId = asOptString(args, "request_id", "requestId")?.trim();
      const rawCaptureId = asOptNum(args, "from_capture_flow_id", "fromCaptureFlowId");
      const url = asOptString(args, "url")?.trim();
      if (reqId && !apiSavedRequests().some((r) => r.id === reqId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到接口 ${reqId}`);
      }
      if (rawCaptureId !== undefined && !CaptureProxy.getFlowDetail(Math.round(rawCaptureId))) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${Math.round(rawCaptureId)}`);
      }
      if (!reqId && rawCaptureId === undefined && !url) {
        throw new CapabilityError(400, "validation_error", "请提供 `request_id`、`from_capture_flow_id` 或 `url`");
      }
      break;
    }

    case "run_api_collection": {
      mutating = true;
      const folderId = asOptString(args, "folder_id", "folderId")?.trim() || null;
      if (folderId && !apiFolders().some((f) => f.id === folderId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到集合目录 ${folderId}`);
      }
      const reqIds = asOptStringArray(args, "request_ids", "requestIds");
      const count = reqIds?.length ?? listRunnerCandidateRequests(folderId).length;
      if (count === 0) {
        throw new CapabilityError(400, "validation_error", "目标集合中暂无可执行的 HTTP 接口");
      }
      const iters = Math.max(1, Math.min(20, Math.round(asOptNum(args, "iterations") ?? 1)));
      wouldChange.push(`批量执行 ${count} 个接口 × ${iters} 轮`);
      break;
    }

    default:
      handled = false;
      break;
  }
  ctx.mutating = mutating;
  ctx.dangerous = dangerous;
  return handled;
}
