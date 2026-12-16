import { Clipboard, signal } from "nsh";
import {
  AgentApi,
  type AgentApiActionResult,
  type AgentApiStatus,
  type ApiHistoryEntry,
} from "miowire-native";
import { hydrateLocals } from "./localsStore";
import {
  activeTab,
  appMode,
  apps,
  captureQuicBlockActive,
  connections,
  engineRunning,
  globalBypass,
  globalExpiresAt,
  pickDirectoryPath,
  pipes,
  preferences,
  pushToast,
  rules,
  settingsActiveSection,
  windowVisible,
} from "./miowireStore";
import {
  captureConfig,
  captureScriptDialogOpen,
  captureStatus,
  refreshCaptureStatusSync,
  selectedFlowId,
} from "./captureStore";
import { formatPipeSummary, resolveBindingPipe } from "./ruleEngine";
import {
  activeApiTab,
  apiActiveEnvId,
  apiEnvironments,
  apiFolders,
  apiHistory,
  apiSavedRequests,
  apiSidebarSection,
  apiTabs,
  getApiWorkspaceAiSummary,
} from "./apiStore";
import {
  aiRedactCaptureSecrets,
  CapabilityError,
  type JsonObj,
  type PreflightDraft,
  setAiRedactCaptureSecrets,
} from "./agentApi/helpers";
import { dispatchShapingTool, preflightShapingTool } from "./agentApi/shapingHandlers";
import { dispatchCaptureTool, preflightCaptureTool } from "./agentApi/captureHandlers";
import { dispatchApiTool, preflightApiTool } from "./agentApi/apiHandlers";

export { aiRedactCaptureSecrets, setAiRedactCaptureSecrets };

export const agentApiStatus = signal<AgentApiStatus>(AgentApi.getStatus());
export const agentApiHistory = signal<ApiHistoryEntry[]>(AgentApi.getHistory());
let lastHistorySeq = agentApiStatus().historySeq;

function syncStatus(st: AgentApiStatus): void {
  agentApiStatus.set(st);
  if (st.historySeq !== lastHistorySeq) {
    lastHistorySeq = st.historySeq;
    agentApiHistory.set(AgentApi.getHistory());
  }
}

export function setAgentApiEnabled(enabled: boolean): AgentApiActionResult {
  const res = AgentApi.setEnabled(enabled, true);
  syncStatus(res.status);
  pushToast({
    title: res.ok ? (enabled ? "已开启本地 AI API" : "已关闭本地 AI API") : "AI API 切换失败",
    description: res.message,
    tone: res.ok ? (enabled ? "success" : "info") : "destructive",
  });
  return res;
}

export function refreshAgentApiStatus(): AgentApiStatus {
  const st = AgentApi.getStatus();
  syncStatus(st);
  return st;
}

export function refreshAgentApiHistory(): ApiHistoryEntry[] {
  const st = AgentApi.getStatus();
  lastHistorySeq = st.historySeq;
  agentApiStatus.set(st);
  const items = AgentApi.getHistory();
  agentApiHistory.set(items);
  return items;
}

export function pollAgentApiHistoryIfChanged(): void {
  const cur = agentApiStatus();
  if (!cur.running && !cur.enabled) return;
  const st = AgentApi.getStatus();
  if (
    st.historySeq !== lastHistorySeq ||
    st.running !== cur.running ||
    st.boundPort !== cur.boundPort
  ) {
    syncStatus(st);
  }
}

export function clearAgentApiHistory(): void {
  const st = AgentApi.clearHistory();
  lastHistorySeq = st.historySeq;
  agentApiStatus.set(st);
  agentApiHistory.set([]);
  pushToast({ title: "已清空 API 请求历史", tone: "info" });
}

export function installAgentSkill(): AgentApiActionResult {
  return installAgentSkillTarget("agents", "~/.agents");
}

export function uninstallAgentSkill(): AgentApiActionResult {
  return uninstallAgentSkillTarget("agents", "~/.agents");
}

export function installAgentSkillTarget(targetId: string, label?: string): AgentApiActionResult {
  const res = AgentApi.installSkillTarget(targetId);
  syncStatus(res.status);
  pushToast({
    title: res.ok
      ? `已安装 / 更新 ${label ?? targetId} Skill`
      : `安装 ${label ?? targetId} Skill 失败`,
    description: res.message,
    tone: res.ok ? "success" : "destructive",
  });
  return res;
}

export function uninstallAgentSkillTarget(targetId: string, label?: string): AgentApiActionResult {
  const res = AgentApi.uninstallSkillTarget(targetId);
  syncStatus(res.status);
  pushToast({
    title: res.ok
      ? `已移除 ${label ?? targetId} Skill`
      : `移除 ${label ?? targetId} Skill 失败`,
    description: res.message,
    tone: res.ok ? "info" : "destructive",
  });
  return res;
}

export async function installAgentSkillToCustomDir(): Promise<AgentApiActionResult | null> {
  const picked = await pickDirectoryPath();
  if (!picked) return null;
  const res = AgentApi.installSkillToCustomDir(picked);
  syncStatus(res.status);
  pushToast({
    title: res.ok ? "已安装 MioWire Skill 到自定义目录" : "安装到自定义目录失败",
    description: res.message,
    tone: res.ok ? "success" : "destructive",
  });
  return res;
}

export function openAgentSkillDir(dirPath: string): void {
  const res = AgentApi.openSkillDir(dirPath);
  if (!res.ok) {
    pushToast({
      title: "无法打开 Skill 目录",
      description: res.message,
      tone: "warning",
    });
  }
}

export async function copyAgentSkillMarkdown(): Promise<void> {
  await Clipboard.write({ text: AgentApi.renderSkill() });
  pushToast({
    title: "已复制 SKILL.md 内容",
    description: "可直接粘贴到任意支持 Skill 的 AI 工具中使用",
    tone: "success",
  });
}

export async function copyAgentBaseUrl(): Promise<void> {
  const st = agentApiStatus();
  await Clipboard.write({ text: st.baseUrl });
  pushToast({
    title: st.running ? `已复制 ${st.baseUrl}` : "已复制默认地址（服务尚未开启）",
    tone: "success",
  });
}


async function dispatchTool(tool: string, args: JsonObj): Promise<unknown> {
  const shapingRes = await dispatchShapingTool(tool, args, () => agentApiStatus());
  if (shapingRes.handled) return shapingRes.value;
  const captureRes = await dispatchCaptureTool(tool, args);
  if (captureRes.handled) return captureRes.value;
  const apiRes = await dispatchApiTool(tool, args);
  if (apiRes.handled) return apiRes.value;
  throw new Error(`未知能力 "${tool}"；请先调用 GET /api/ai/capabilities 查看全部支持的能力`);
}

// ============================================================================
// Live Scope Snapshot & Dry-Run Pre-Flight Validation
// ============================================================================

function buildScopeSnapshot() {
  const st = AgentApi.getStatus();
  const prefs = preferences();
  const pipeList = pipes();
  const appList = apps();
  const ruleList = [...rules()].sort((a, b) => a.priority - b.priority);
  refreshCaptureStatusSync();
  const capSt = captureStatus();
  const capCfg = captureConfig();
  const apiSum = getApiWorkspaceAiSummary();
  return {
    instance_id: st.instanceId,
    base_url: st.baseUrl,
    port_range: st.portRange,
    app_mode: appMode(),
    active_tab: activeTab(),
    in_settings: activeTab() === "settings",
    settings_section: settingsActiveSection(),
    sidebar_collapsed: prefs.sidebarCollapsed,
    window_visible: windowVisible(),
    engine_running: engineRunning(),
    global_bypass: globalBypass(),
    global_expires_at: globalExpiresAt(),
    counts: {
      pipes: pipeList.length,
      apps: appList.length,
      rules: ruleList.length,
      connections: connections().length,
      capture_flows: capSt.flowCount,
      capture_scripts: capCfg.scriptRules.length,
      api_folders: apiFolders().length,
      api_requests: apiSavedRequests().length,
      api_environments: apiEnvironments().length,
      api_history: apiHistory().length,
    },
    api: {
      folders_count: apiFolders().length,
      saved_requests: apiSavedRequests().length,
      environments_count: apiEnvironments().length,
      active_env_id: apiActiveEnvId(),
      active_env_name: apiSum.active_env_name,
      history_count: apiHistory().length,
      open_tabs_count: apiTabs().length,
      active_tab_name: activeApiTab().draft.name,
      sidebar_section: apiSidebarSection(),
    },
    capture: {
      running: capSt.running,
      recording: capSt.recording,
      port: capSt.port,
      system_proxy_active: capSt.systemProxyActive,
      decrypt_https: capSt.decryptHttps,
      strip_alt_svc: capSt.stripAltSvc,
      block_quic_udp443: capCfg.blockQuicUdp443,
      quic_block_active: captureQuicBlockActive(),
      ca_trusted: capSt.caTrusted,
      upstream_mode: capSt.upstreamMode,
      upstream_addr:
        capSt.upstreamMode !== "direct" ? `${capSt.upstreamHost}:${capSt.upstreamPort}` : null,
      flow_count: capSt.flowCount,
      selected_flow_id: selectedFlowId(),
      script_rules_count: capCfg.scriptRules.length,
      script_dialog_open: captureScriptDialogOpen(),
      credentials_redacted: aiRedactCaptureSecrets(),
    },
    pipes: pipeList.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      bandwidthMode: p.bandwidthMode,
      summary: formatPipeSummary(p.pipe),
    })),
    apps: appList.map((a) => {
      const group = a.pipeGroupId ? pipeList.find((p) => p.id === a.pipeGroupId) ?? null : null;
      const resolved = resolveBindingPipe(a.binding, pipeList, group);
      return {
        id: a.id,
        name: a.name,
        exePath: a.exePath,
        enabled: a.enabled,
        pipeGroupName: group?.name ?? null,
        effectiveSummary: resolved.pipe ? formatPipeSummary(resolved.pipe) : "直通",
      };
    }),
    rules: ruleList.map((r) => {
      const resolved = resolveBindingPipe(r.binding, pipeList, null);
      return {
        id: r.id,
        priority: r.priority,
        name: r.name,
        enabled: r.enabled,
        expression: r.expression,
        conflictMode: r.conflictMode,
        boundPipeName: resolved.sourceName,
      };
    }),
    preferences: {
      language: prefs.language,
      appearance: prefs.appearance,
      bypassLan: prefs.bypassLan,
      bypassLoopback: prefs.bypassLoopback,
      bypassDns: prefs.bypassDns,
      maxQueueMb: prefs.maxQueueMb,
      confirmDangerousRules: prefs.confirmDangerousRules,
      defaultConflictMode: prefs.defaultConflictMode,
    },
  };
}

function preflightCapability(tool: string, args: JsonObj) {
  const ctx: PreflightDraft = {
    mutating: false,
    dangerous: false,
    wouldChange: [],
    warnings: [],
  };
  const handled =
    preflightShapingTool(tool, args, ctx) ||
    preflightCaptureTool(tool, args, ctx) ||
    preflightApiTool(tool, args, ctx);
  if (!handled) {
    throw new CapabilityError(404, "capability_not_found", `未知能力 "${tool}"`);
  }
  return {
    valid: true,
    capability: tool,
    validation_level: "local_preconditions",
    execution_guaranteed: false,
    not_checked: ["runtime_driver_enforcement", "os_process_exit_before_execution"],
    mutating: ctx.mutating,
    dangerous: ctx.dangerous,
    would_change: ctx.wouldChange,
    warnings: ctx.warnings,
  };
}

let bridgeStarted = false;

export function startAgentApiBridge(): void {
  if (bridgeStarted) return;
  bridgeStarted = true;

  void hydrateLocals().then(({ locals, mutatedKeys }) => {
    if (!mutatedKeys.has("aiRedactCaptureSecrets")) {
      aiRedactCaptureSecrets.set(locals.aiRedactCaptureSecrets);
    }
  });

  // Auto-start loopback HTTP listener on dynamic range 47320-47329 if persisted `enabled: true`
  const initial = AgentApi.getStatus();
  if (initial.enabled && !initial.running) {
    const res = AgentApi.setEnabled(true, false);
    syncStatus(res.status);
  } else {
    syncStatus(initial);
  }

  for (const target of agentApiStatus().skillTargets) {
    if (target.managed && target.installed && target.state === "outdated") {
      try {
        const upg = AgentApi.installSkillTarget(target.id);
        if (upg.ok) syncStatus(upg.status);
      } catch {
        // Ignore silent startup skill upgrade failures
      }
    }
  }

  void (async () => {
    while (bridgeStarted) {
      try {
        const req = await AgentApi.nextRequest();
        if (!req) continue;

        let parsedArgs: JsonObj = {};
        try {
          const parsed = JSON.parse(req.argsJson || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            parsedArgs = parsed as JsonObj;
          }
        } catch (err) {
          AgentApi.respond(req.id, false, 400, "invalid_json", `无效参数 JSON: ${String(err)}`);
          setTimeout(refreshAgentApiHistory, 25);
          continue;
        }

        try {
          const result =
            req.tool === "__scope"
              ? buildScopeSnapshot()
              : req.mode === "dryRun"
                ? preflightCapability(req.tool, parsedArgs)
                : await dispatchTool(req.tool, parsedArgs);
          AgentApi.respond(req.id, true, 200, "", JSON.stringify(result));
        } catch (err) {
          if (err instanceof CapabilityError) {
            AgentApi.respond(req.id, false, err.statusCode, err.code, err.message);
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            const isNotFound = msg.includes("未找到") || msg.includes("不存在");
            AgentApi.respond(
              req.id,
              false,
              isNotFound ? 404 : 400,
              isNotFound ? "resource_not_found" : "operation_failed",
              msg,
            );
          }
        }
        setTimeout(refreshAgentApiHistory, 25);
      } catch {
        // Keep bridge loop resilient across transient errors
      }
    }
  })();
}
