import { CaptureProxy, type CaptureHeaderEntry } from "miowire-native";
import { captureQuicBlockActive, switchAppMode } from "../miowireStore";
import {
  activePendingBreakpointId,
  addCaptureBreakpointRule,
  addCaptureScriptRule,
  breakpointInterceptOpen,
  captureBreakpointDialogOpen,
  captureConfig,
  captureScriptDialogOpen,
  captureStatus,
  clearCaptureFlowsAction,
  deleteCaptureBreakpointRule,
  deleteCaptureFlowAction,
  deleteCaptureScriptRule,
  importCaptureHarAction,
  pendingBreakpoints,
  refreshCaptureFlowsNow,
  refreshCaptureStatusSync,
  refreshPendingBreakpointsNow,
  releaseAllBreakpointsAction,
  resolvePendingBreakpointAction,
  selectCaptureFlowAction,
  selectedCaptureBreakpointId,
  selectedCaptureScriptId,
  startCaptureProxyAction,
  stopCaptureProxyAction,
  toggleCaptureBreakpointsEnabled,
  updateCaptureBreakpointRule,
  updateCaptureConfigAction,
  updateCaptureScriptRule,
  type CaptureBreakpointRuleConfig,
  type CaptureScriptRuleConfig,
} from "../captureStore";
import {
  aiRedactCaptureSecrets,
  asOptBool,
  asOptNum,
  asOptString,
  assertValidJsScript,
  buildCaptureConfigPatch,
  CapabilityError,
  formatBodyForAi,
  hasAnyKey,
  type JsonObj,
  normalizeCaptureMethods,
  normalizeCapturePhase,
  parseHeadersInput,
  type PreflightDraft,
  redactCookiesList,
  redactCurlCommand,
  redactHarJson,
  redactHeadersList,
  redactQueryList,
  redactUrlQueryParams,
  sanitizeCaptureConfigForAi,
} from "./helpers";

const NOT_HANDLED = Symbol("not_handled");

export async function dispatchCaptureTool(
  tool: string,
  args: JsonObj,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  const exec = async (): Promise<unknown> => {
  switch (tool) {
    case "get_capture_status": {
      refreshCaptureStatusSync();
      const status = captureStatus();
      const detectUpstreams = asOptBool(args, "detect_upstreams", "detectUpstreams") ?? false;
      const detectedUpstreams = detectUpstreams
        ? await CaptureProxy.detectUpstreamProxies()
        : undefined;
      return {
        status,
        config: sanitizeCaptureConfigForAi(captureConfig()),
        quic_block_active: captureQuicBlockActive(),
        credentials_redacted: aiRedactCaptureSecrets(),
        ...(detectedUpstreams !== undefined ? { detected_upstreams: detectedUpstreams } : {}),
      };
    }

    case "set_capture_state": {
      const running = asOptBool(args, "running");
      const recording = asOptBool(args, "recording");
      const openScriptDialog = asOptBool(args, "open_script_dialog", "openScriptDialog");
      const switchUi = asOptBool(args, "switch_ui", "switchUi") ?? false;
      const prevCfg = captureConfig();
      const patch = buildCaptureConfigPatch(args);
      const hasPatch = Object.keys(patch).length > 0;

      if (running === true) {
        await startCaptureProxyAction(hasPatch ? patch : undefined);
      } else if (running === false) {
        if (hasPatch) updateCaptureConfigAction(patch);
        stopCaptureProxyAction();
      } else if (hasPatch) {
        const needsRestart =
          captureStatus().running &&
          ((patch.port !== undefined && patch.port !== prevCfg.port) ||
            (patch.systemProxy !== undefined && patch.systemProxy !== prevCfg.systemProxy) ||
            (patch.upstreamMode !== undefined && patch.upstreamMode !== prevCfg.upstreamMode) ||
            (patch.upstreamHost !== undefined && patch.upstreamHost !== prevCfg.upstreamHost) ||
            (patch.upstreamPort !== undefined && patch.upstreamPort !== prevCfg.upstreamPort));
        if (needsRestart) {
          await startCaptureProxyAction(patch);
        } else {
          updateCaptureConfigAction(patch);
        }
      }

      if (recording !== undefined) {
        const st = CaptureProxy.setRecording(recording);
        captureStatus.set(st);
      }
      if (switchUi || openScriptDialog === true) {
        switchAppMode("capture");
      }
      if (openScriptDialog !== undefined) {
        captureScriptDialogOpen.set(openScriptDialog);
      }

      refreshCaptureStatusSync();
      const finalStatus = captureStatus();
      const finalCfg = captureConfig();
      const caWarning =
        finalStatus.running && finalStatus.decryptHttps && !finalStatus.caTrusted
          ? "当前尚未安装信任 MioWire Root CA，HTTPS 请求解密可能触发证书错误；请在 MioWire 抓包界面点击证书图标手动安装 Root CA。"
          : null;
      return {
        status: finalStatus,
        config: sanitizeCaptureConfigForAi(finalCfg),
        quic_block_active: captureQuicBlockActive(),
        credentials_redacted: aiRedactCaptureSecrets(),
        ...(caWarning ? { ca_warning: caWarning } : {}),
      };
    }

    case "manage_capture_scripts": {
      const action = asOptString(args, "action") ?? "list";
      const switchUi = asOptBool(args, "switch_ui", "switchUi") ?? false;
      const openDialog = asOptBool(args, "open_dialog_in_ui", "openDialogInUi") ?? false;
      if (switchUi || openDialog) switchAppMode("capture");

      if (action === "list") {
        if (openDialog) captureScriptDialogOpen.set(true);
        return { rules: captureConfig().scriptRules };
      }

      if (action === "clear") {
        const prevCount = captureConfig().scriptRules.length;
        updateCaptureConfigAction({ scriptRules: [] });
        selectedCaptureScriptId.set(null);
        return { ok: true, cleared_count: prevCount, rules: [] };
      }

      const rawCode = asOptString(args, "code", "script");
      if (rawCode !== undefined) assertValidJsScript(rawCode, "抓包重写脚本");

      if (action === "add") {
        const phase = normalizeCapturePhase(asOptString(args, "phase") ?? "onRequest");
        const methods = normalizeCaptureMethods(args);
        const created = addCaptureScriptRule({
          name: asOptString(args, "name")?.trim() || undefined,
          enabled: asOptBool(args, "enabled") ?? true,
          urlPattern: asOptString(args, "url_pattern", "urlPattern") ?? "*",
          methods,
          phase,
          ...(rawCode !== undefined ? { script: rawCode } : {}),
        });
        if (openDialog) {
          selectedCaptureScriptId.set(created.id);
          captureScriptDialogOpen.set(true);
        }
        return { ok: true, rule: created, rule_id: created.id, rules: captureConfig().scriptRules };
      }

      const ruleId = asOptString(args, "rule_id", "ruleId")?.trim();
      if (!ruleId) throw new CapabilityError(400, "validation_error", "缺少重写规则 ID `rule_id`");
      const existing = captureConfig().scriptRules.find((r) => r.id === ruleId);
      if (!existing) throw new CapabilityError(404, "resource_not_found", `未找到抓包重写规则 ${ruleId}`);

      if (action === "delete") {
        deleteCaptureScriptRule(ruleId);
        return { ok: true, deleted_rule_id: ruleId, rules: captureConfig().scriptRules };
      }

      if (action === "toggle") {
        const nextEnabled = asOptBool(args, "enabled") ?? !existing.enabled;
        updateCaptureScriptRule(ruleId, { enabled: nextEnabled });
        if (openDialog) {
          selectedCaptureScriptId.set(ruleId);
          captureScriptDialogOpen.set(true);
        }
        return {
          ok: true,
          rule: captureConfig().scriptRules.find((r) => r.id === ruleId),
          rules: captureConfig().scriptRules,
        };
      }

      if (action === "update") {
        const patch: Partial<CaptureScriptRuleConfig> = {};
        const name = asOptString(args, "name")?.trim();
        if (name) patch.name = name;
        const en = asOptBool(args, "enabled");
        if (en !== undefined) patch.enabled = en;
        const urlPat = asOptString(args, "url_pattern", "urlPattern");
        if (urlPat !== undefined) patch.urlPattern = urlPat;
        if (hasAnyKey(args, ["methods", "method_filter", "methodFilter"])) {
          patch.methods = normalizeCaptureMethods(args);
        }
        const ph = asOptString(args, "phase");
        if (ph !== undefined) patch.phase = normalizeCapturePhase(ph);
        if (rawCode !== undefined) patch.script = rawCode;
        updateCaptureScriptRule(ruleId, patch);
        if (openDialog) {
          selectedCaptureScriptId.set(ruleId);
          captureScriptDialogOpen.set(true);
        }
        return {
          ok: true,
          rule: captureConfig().scriptRules.find((r) => r.id === ruleId),
          rules: captureConfig().scriptRules,
        };
      }

      throw new CapabilityError(400, "validation_error", "`action` 仅支持 list | add | update | delete | toggle | clear");
    }

    case "import_export_capture_har": {
      const action = asOptString(args, "action");
      if (action === "export") {
        const limit = Math.max(1, Math.min(1000, Math.round(asOptNum(args, "limit") ?? 200)));
        const explicitIds = Array.isArray(args.flow_ids ?? args.flowIds)
          ? ((args.flow_ids ?? args.flowIds) as unknown[]).map((x) => Math.round(Number(x))).filter((n) => Number.isFinite(n) && n >= 0)
          : CaptureProxy.listFlows(JSON.stringify({ search: "", searchBody: false, category: "all", host: "", process: "", limit })).flows.map((f) => f.id);
        const rawHar = CaptureProxy.exportHar(JSON.stringify(explicitIds));
        const harJson = aiRedactCaptureSecrets() ? redactHarJson(rawHar) : rawHar;
        return {
          ok: true,
          action,
          count: explicitIds.length,
          redacted: aiRedactCaptureSecrets(),
          har_json: harJson,
        };
      }
      if (action === "import") {
        const harJson = asOptString(args, "har_json", "harJson");
        if (!harJson?.trim()) {
          throw new CapabilityError(400, "validation_error", "请提供 HAR 1.2 内容 `har_json`");
        }
        const ok = importCaptureHarAction(harJson);
        if (!ok) {
          throw new CapabilityError(400, "validation_error", "HAR 解析或导入失败，请确认格式为有效的 HAR 1.2 JSON");
        }
        if (asOptBool(args, "switch_ui", "switchUi")) {
          switchAppMode("capture");
        }
        return {
          ok: true,
          action,
          flow_count: captureStatus().flowCount,
        };
      }
      throw new CapabilityError(400, "validation_error", "`action` 仅支持 export | import");
    }

    case "list_capture_flows": {
      const search = asOptString(args, "search") ?? "";
      const searchBody = asOptBool(args, "search_body", "searchBody") ?? false;
      const category = asOptString(args, "category") ?? "all";
      const host = asOptString(args, "host") ?? "";
      const process = asOptString(args, "process") ?? "";
      const methodFilter = asOptString(args, "method")?.trim().toUpperCase();
      const statusMin = asOptNum(args, "status_min", "statusMin");
      const statusMax = asOptNum(args, "status_max", "statusMax");
      const onlyErrors = asOptBool(args, "only_errors", "onlyErrors") ?? false;
      const limit = Math.max(1, Math.min(100, Math.round(asOptNum(args, "limit") ?? 50)));

      const listRes = CaptureProxy.listFlows(
        JSON.stringify({
          search,
          searchBody,
          category,
          host,
          process,
          limit: 500,
        }),
      );

      let filtered = listRes.flows;
      if (methodFilter) {
        filtered = filtered.filter((f) => f.method.toUpperCase() === methodFilter);
      }
      if (statusMin !== undefined) {
        filtered = filtered.filter((f) => f.status >= statusMin);
      }
      if (statusMax !== undefined) {
        filtered = filtered.filter((f) => f.status <= statusMax);
      }
      if (onlyErrors) {
        filtered = filtered.filter((f) => f.status >= 400 || f.state === "error" || Boolean(f.error));
      }

      const redact = aiRedactCaptureSecrets();
      const returned = filtered.slice(0, limit).map((f) =>
        redact
          ? { ...f, url: redactUrlQueryParams(f.url), path: redactUrlQueryParams(f.path) }
          : f,
      );
      return {
        redacted: redact,
        revision: listRes.revision,
        total_count: listRes.totalCount,
        matched_count: filtered.length,
        returned_count: returned.length,
        flows: returned,
        domains: listRes.domains.slice(0, 20),
        processes: listRes.processes.slice(0, 20),
      };
    }

    case "get_capture_flow_detail": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      const detail = CaptureProxy.getFlowDetail(flowId);
      if (!detail) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }

      const selectInUi = asOptBool(args, "select_in_ui", "selectInUi") ?? false;
      if (selectInUi) {
        switchAppMode("capture");
        selectCaptureFlowAction(flowId);
      }

      const maxBodyChars = Math.max(
        1024,
        Math.min(65536, Math.round(asOptNum(args, "max_body_chars", "maxBodyChars") ?? 16384)),
      );
      const includeFrames = asOptBool(args, "include_frames", "includeFrames") ?? true;
      const redact = aiRedactCaptureSecrets();
      const summary = redact
        ? {
            ...detail.summary,
            url: redactUrlQueryParams(detail.summary.url),
            path: redactUrlQueryParams(detail.summary.path),
          }
        : detail.summary;

      return {
        redacted: redact,
        summary,
        requestHeaders: redactHeadersList(detail.requestHeaders, redact),
        responseHeaders: redactHeadersList(detail.responseHeaders, redact),
        queryParams: redactQueryList(detail.queryParams, redact),
        requestCookies: redactCookiesList(detail.requestCookies, redact),
        responseCookies: redactCookiesList(detail.responseCookies, redact),
        requestBody: formatBodyForAi(detail.requestBody, maxBodyChars),
        responseBody: formatBodyForAi(detail.responseBody, maxBodyChars),
        wsFrames: includeFrames ? detail.wsFrames.slice(0, 100) : [],
        sseEvents: includeFrames ? detail.sseEvents.slice(0, 100) : [],
        timing: detail.timing,
      };
    }

    case "clear_capture_flows": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      const clearAll = asOptBool(args, "all") ?? false;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        deleteCaptureFlowAction(flowId);
        return {
          ok: true,
          deleted_flow_id: flowId,
          cleared_all: false,
          remaining_flows: captureStatus().flowCount,
        };
      }
      if (clearAll) {
        const before = captureStatus().flowCount;
        clearCaptureFlowsAction();
        return {
          ok: true,
          deleted_count: before,
          cleared_all: true,
          remaining_flows: captureStatus().flowCount,
        };
      }
      throw new CapabilityError(400, "validation_error", "请传入 `flow_id`（删除单条）或 `all: true`（清空全部）");
    }

    case "replay_capture_flow": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      const methodOverride = asOptString(args, "method")?.trim().toUpperCase();
      const urlOverride = asOptString(args, "url")?.trim();
      const headersOverride = parseHeadersInput(args.headers);
      const bodyOverride = asOptString(args, "body");

      let replayRes;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        const orig = flowId >= 0 ? CaptureProxy.getFlowDetail(flowId) : null;
        if (!orig) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        const hasOverrides =
          methodOverride !== undefined ||
          urlOverride !== undefined ||
          headersOverride !== undefined ||
          bodyOverride !== undefined;
        if (!hasOverrides) {
          replayRes = await CaptureProxy.repeatFlow(flowId);
        } else {
          const skipNames = new Set([
            "host",
            "content-length",
            "content-encoding",
            "proxy-connection",
            "connection",
            "keep-alive",
          ]);
          const mergedHeaders: CaptureHeaderEntry[] = orig.requestHeaders.filter(
            (h) => !skipNames.has(h.name.toLowerCase()) && !h.name.startsWith(":"),
          );
          if (headersOverride) {
            for (const ov of headersOverride) {
              const lower = ov.name.toLowerCase();
              const idx = mergedHeaders.findIndex((x) => x.name.toLowerCase() === lower);
              if (idx >= 0) {
                mergedHeaders[idx] = { name: ov.name, value: ov.value };
              } else {
                mergedHeaders.push({ name: ov.name, value: ov.value });
              }
            }
          }
          replayRes = await CaptureProxy.replayRequest(
            JSON.stringify({
              method: methodOverride || orig.summary.method.toUpperCase() || "GET",
              url: urlOverride || orig.summary.url,
              headers: mergedHeaders,
              body: bodyOverride !== undefined ? bodyOverride : orig.requestBody.text ?? "",
            }),
          );
        }
      } else {
        if (!urlOverride || (!urlOverride.startsWith("http://") && !urlOverride.startsWith("https://"))) {
          throw new CapabilityError(400, "validation_error", "无 `flow_id` 时请提供完整的 `http://` 或 `https://` `url`");
        }
        replayRes = await CaptureProxy.replayRequest(
          JSON.stringify({
            method: methodOverride || "GET",
            url: urlOverride,
            headers: headersOverride ?? [],
            body: bodyOverride ?? "",
          }),
        );
      }

      refreshCaptureFlowsNow(true);
      const newSummary =
        replayRes.flowId !== null && replayRes.flowId !== undefined
          ? (CaptureProxy.getFlowDetail(replayRes.flowId)?.summary ?? null)
          : null;
      return {
        ok: replayRes.ok,
        message: replayRes.message,
        new_flow_id: replayRes.flowId ?? null,
        summary: newSummary,
      };
    }

    case "manage_capture_breakpoints": {
      const action = asOptString(args, "action") ?? "list";
      const switchUi = asOptBool(args, "switch_ui", "switchUi") ?? false;
      const openDialog = asOptBool(args, "open_dialog_in_ui", "openDialogInUi") ?? false;
      if (switchUi || openDialog) switchAppMode("capture");

      if (action === "list") {
        if (openDialog) captureBreakpointDialogOpen.set(true);
        return {
          breakpoints_enabled: captureConfig().breakpointsEnabled,
          rules: captureConfig().breakpointRules,
        };
      }
      if (action === "set_enabled") {
        const en = asOptBool(args, "enabled");
        toggleCaptureBreakpointsEnabled(en);
        if (openDialog) captureBreakpointDialogOpen.set(true);
        return {
          ok: true,
          breakpoints_enabled: captureConfig().breakpointsEnabled,
          rules: captureConfig().breakpointRules,
        };
      }
      if (action === "clear") {
        const prevCount = captureConfig().breakpointRules.length;
        updateCaptureConfigAction({ breakpointRules: [], breakpointsEnabled: false });
        selectedCaptureBreakpointId.set(null);
        return { ok: true, cleared_count: prevCount, rules: [] };
      }
      if (action === "add") {
        const created = addCaptureBreakpointRule({
          name: asOptString(args, "name")?.trim() || undefined,
          enabled: asOptBool(args, "enabled") ?? true,
          urlPattern: asOptString(args, "url_pattern", "urlPattern") ?? "*",
          methods: normalizeCaptureMethods(args),
          breakOnRequest: asOptBool(args, "break_on_request", "breakOnRequest") ?? true,
          breakOnResponse: asOptBool(args, "break_on_response", "breakOnResponse") ?? true,
        });
        if (openDialog) {
          selectedCaptureBreakpointId.set(created.id);
          captureBreakpointDialogOpen.set(true);
        }
        return { ok: true, rule: created, rule_id: created.id, rules: captureConfig().breakpointRules };
      }

      const ruleId = asOptString(args, "rule_id", "ruleId")?.trim();
      if (!ruleId) throw new CapabilityError(400, "validation_error", "缺少断点规则 ID `rule_id`");
      const existing = captureConfig().breakpointRules.find((r) => r.id === ruleId);
      if (!existing) throw new CapabilityError(404, "resource_not_found", `未找到断点规则 ${ruleId}`);

      if (action === "delete") {
        deleteCaptureBreakpointRule(ruleId);
        return { ok: true, deleted_rule_id: ruleId, rules: captureConfig().breakpointRules };
      }
      if (action === "toggle") {
        updateCaptureBreakpointRule(ruleId, { enabled: asOptBool(args, "enabled") ?? !existing.enabled });
        if (openDialog) {
          selectedCaptureBreakpointId.set(ruleId);
          captureBreakpointDialogOpen.set(true);
        }
        return {
          ok: true,
          rule: captureConfig().breakpointRules.find((r) => r.id === ruleId),
          rules: captureConfig().breakpointRules,
        };
      }
      if (action === "update") {
        const patch: Partial<CaptureBreakpointRuleConfig> = {};
        const name = asOptString(args, "name")?.trim();
        if (name) patch.name = name;
        const en = asOptBool(args, "enabled");
        if (en !== undefined) patch.enabled = en;
        const urlPat = asOptString(args, "url_pattern", "urlPattern");
        if (urlPat !== undefined) patch.urlPattern = urlPat;
        if (hasAnyKey(args, ["methods", "method_filter", "methodFilter"])) {
          patch.methods = normalizeCaptureMethods(args);
        }
        const br = asOptBool(args, "break_on_request", "breakOnRequest");
        if (br !== undefined) patch.breakOnRequest = br;
        const bresp = asOptBool(args, "break_on_response", "breakOnResponse");
        if (bresp !== undefined) patch.breakOnResponse = bresp;
        updateCaptureBreakpointRule(ruleId, patch);
        if (openDialog) {
          selectedCaptureBreakpointId.set(ruleId);
          captureBreakpointDialogOpen.set(true);
        }
        return {
          ok: true,
          rule: captureConfig().breakpointRules.find((r) => r.id === ruleId),
          rules: captureConfig().breakpointRules,
        };
      }
      throw new CapabilityError(400, "validation_error", `不支持的断点操作 \`${action}\``);
    }

    case "resolve_capture_breakpoint": {
      const action = asOptString(args, "action") ?? "list_pending";
      const openDialog = asOptBool(args, "open_dialog_in_ui", "openDialogInUi") ?? false;
      const pending = refreshPendingBreakpointsNow(false);

      if (action === "list_pending") {
        if (openDialog && pending.length > 0) {
          switchAppMode("capture");
          activePendingBreakpointId.set(pending[0]!.id);
          breakpointInterceptOpen.set(true);
        }
        return { count: pending.length, pending };
      }
      if (action === "release_all") {
        releaseAllBreakpointsAction();
        return { ok: true, released_count: pending.length, pending: [] };
      }
      if (action === "resolve") {
        const bpId = asOptNum(args, "breakpoint_id", "breakpointId") ?? pending[0]?.id;
        if (bpId === undefined) {
          throw new CapabilityError(404, "resource_not_found", "当前没有等待处理的暂停断点");
        }
        const resAction = (asOptString(args, "resolution_action", "resolutionAction") ?? "continue").toLowerCase();
        if (resAction !== "continue" && resAction !== "abort" && resAction !== "mock") {
          throw new CapabilityError(400, "validation_error", "`resolution_action` 仅支持 continue | abort | mock");
        }
        const parsedHdrs = args.headers !== undefined ? parseHeadersInput(args.headers) : undefined;
        const ok = resolvePendingBreakpointAction(Math.round(bpId), {
          action: resAction,
          method: asOptString(args, "method"),
          url: asOptString(args, "url"),
          status: asOptNum(args, "status"),
          headers: parsedHdrs,
          body: asOptString(args, "body"),
        });
        return {
          ok,
          breakpoint_id: Math.round(bpId),
          resolution_action: resAction,
          remaining_count: pendingBreakpoints().length,
        };
      }
      throw new CapabilityError(400, "validation_error", "`action` 仅支持 list_pending | resolve | release_all");
    }

    case "export_capture_curl": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      const rawCurl = CaptureProxy.exportCurl(flowId);
      if (!rawCurl) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      const redact = aiRedactCaptureSecrets();
      const curl = redact
        ? redactCurlCommand(rawCurl, CaptureProxy.getFlowDetail(flowId) ?? null)
        : rawCurl;
      return {
        flow_id: flowId,
        redacted: redact,
        curl,
      };
    }
    default:
      return NOT_HANDLED;
  }
  };
  const res = await exec();
  return res === NOT_HANDLED ? { handled: false } : { handled: true, value: res };
}

export function preflightCaptureTool(tool: string, args: JsonObj, ctx: PreflightDraft): boolean {
  const { wouldChange, warnings } = ctx;
  let mutating = ctx.mutating;
  let dangerous = ctx.dangerous;
  let handled = true;
  switch (tool) {
    case "get_capture_status":
    case "list_capture_flows":
      break;

    case "set_capture_state": {
      mutating = true;
      const patch = buildCaptureConfigPatch(args);
      const running = asOptBool(args, "running");
      const recording = asOptBool(args, "recording");
      const curStatus = captureStatus();
      const curCfg = captureConfig();
      const willRun = running !== undefined ? running : curStatus.running;
      const willDecrypt = patch.decryptHttps !== undefined ? patch.decryptHttps : curCfg.decryptHttps;
      if (willRun && willDecrypt && !curStatus.caTrusted) {
        warnings.push(
          "当前尚未安装信任 MioWire Root CA，HTTPS 请求可能触发客户端证书错误；请提示用户在抓包页点击证书按钮安装 Root CA（API 不会静默安装证书）",
        );
      }
      if (running === true) wouldChange.push("启动网络抓包代理");
      if (running === false) wouldChange.push("停止网络抓包代理并恢复系统代理");
      if (recording === false) wouldChange.push("暂停抓包录制");
      if (recording === true) wouldChange.push("恢复抓包录制");
      if (Object.keys(patch).length > 0) wouldChange.push("更新抓包代理配置");
      if (wouldChange.length === 0) wouldChange.push("更新抓包状态");
      break;
    }

    case "get_capture_flow_detail": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      if (!CaptureProxy.getFlowDetail(flowId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      break;
    }

    case "clear_capture_flows": {
      mutating = true;
      const rawId = asOptNum(args, "flow_id", "flowId");
      const clearAll = asOptBool(args, "all") ?? false;
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        wouldChange.push(`删除抓包记录 #${flowId}`);
      } else if (clearAll) {
        dangerous = true;
        wouldChange.push(`清空全部 ${captureStatus().flowCount} 条抓包记录`);
      } else {
        throw new CapabilityError(400, "validation_error", "请传入 `flow_id`（删除单条）或 `all: true`（清空全部）");
      }
      break;
    }

    case "replay_capture_flow": {
      mutating = true;
      const rawId = asOptNum(args, "flow_id", "flowId");
      const urlOverride = asOptString(args, "url")?.trim();
      parseHeadersInput(args.headers);
      if (rawId !== undefined) {
        const flowId = Math.round(rawId);
        if (flowId < 0 || !CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        wouldChange.push(`基于抓包记录 #${flowId} 发送重放请求`);
      } else if (urlOverride && (urlOverride.startsWith("http://") || urlOverride.startsWith("https://"))) {
        wouldChange.push(`向 ${urlOverride} 发送调试请求`);
      } else {
        throw new CapabilityError(400, "validation_error", "请提供有效 `flow_id` 或完整 `http://`/`https://` `url`");
      }
      break;
    }

    case "export_capture_curl": {
      const rawId = asOptNum(args, "flow_id", "flowId");
      if (rawId === undefined || rawId < 0) {
        throw new CapabilityError(400, "validation_error", "请提供有效抓包记录 ID `flow_id`");
      }
      const flowId = Math.round(rawId);
      if (!CaptureProxy.exportCurl(flowId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
      }
      break;
    }

    case "manage_capture_scripts": {
      const action = asOptString(args, "action") ?? "list";
      if (action === "list") break;
      mutating = true;
      const rawCode = asOptString(args, "code", "script");
      if (rawCode !== undefined) assertValidJsScript(rawCode, "抓包重写脚本");
      if (action === "clear") {
        dangerous = true;
        wouldChange.push(`清空全部 ${captureConfig().scriptRules.length} 条抓包重写脚本`);
        break;
      }
      if (action === "add") {
        if (asOptString(args, "phase")) normalizeCapturePhase(asOptString(args, "phase")!);
        wouldChange.push(`添加抓包重写规则「${asOptString(args, "name")?.trim() || "未命名规则"}」`);
        break;
      }
      const ruleId = asOptString(args, "rule_id", "ruleId")?.trim();
      if (!ruleId) throw new CapabilityError(400, "validation_error", "缺少重写规则 ID `rule_id`");
      const existing = captureConfig().scriptRules.find((r) => r.id === ruleId);
      if (!existing) throw new CapabilityError(404, "resource_not_found", `未找到抓包重写规则 ${ruleId}`);
      if (action === "delete") dangerous = true;
      wouldChange.push(`${action} 抓包重写规则「${existing.name}」`);
      break;
    }

    case "manage_capture_breakpoints": {
      const action = asOptString(args, "action") ?? "list";
      if (action === "list") break;
      mutating = true;
      if (action === "clear") {
        dangerous = true;
        wouldChange.push(`清空全部 ${captureConfig().breakpointRules.length} 条抓包断点规则`);
        break;
      }
      if (action === "set_enabled") {
        wouldChange.push(`${asOptBool(args, "enabled") === false ? "关闭" : "开启"}抓包交互式断点`);
        break;
      }
      if (action === "add") {
        wouldChange.push(`添加断点规则「${asOptString(args, "name")?.trim() || "未命名断点"}」`);
        break;
      }
      const ruleId = asOptString(args, "rule_id", "ruleId")?.trim();
      if (!ruleId) throw new CapabilityError(400, "validation_error", "缺少断点规则 ID `rule_id`");
      const existing = captureConfig().breakpointRules.find((r) => r.id === ruleId);
      if (!existing) throw new CapabilityError(404, "resource_not_found", `未找到断点规则 ${ruleId}`);
      if (action === "delete") dangerous = true;
      wouldChange.push(`${action} 断点规则「${existing.name}」`);
      break;
    }

    case "resolve_capture_breakpoint": {
      const action = asOptString(args, "action") ?? "list_pending";
      if (action === "list_pending") break;
      mutating = true;
      wouldChange.push(
        action === "release_all"
          ? "放行全部暂停中的抓包断点"
          : `处理抓包断点 (${asOptString(args, "resolution_action", "resolutionAction") ?? "continue"})`,
      );
      break;
    }

    case "import_export_capture_har": {
      const action = asOptString(args, "action");
      if (action === "export") break;
      if (action === "import") {
        mutating = true;
        const harJson = asOptString(args, "har_json", "harJson");
        if (!harJson?.trim()) throw new CapabilityError(400, "validation_error", "请提供 HAR 1.2 内容 `har_json`");
        try {
          const parsed = JSON.parse(harJson) as { log?: { entries?: unknown[] } };
          if (!parsed?.log || !Array.isArray(parsed.log.entries)) {
            throw new Error("缺少 log.entries 数组");
          }
          wouldChange.push(`导入 ${parsed.log.entries.length} 条 HAR 请求记录`);
        } catch (err) {
          throw new CapabilityError(400, "validation_error", `HAR JSON 格式无效: ${String(err)}`);
        }
        break;
      }
      throw new CapabilityError(400, "validation_error", "`action` 仅支持 export | import");
    }
    default:
      handled = false;
      break;
  }
  ctx.mutating = mutating;
  ctx.dangerous = dangerous;
  return handled;
}
