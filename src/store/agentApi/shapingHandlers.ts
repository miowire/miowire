import { CaptureProxy, type AgentApiStatus } from "miowire-native";
import {
  activeTab,
  addAppFromProcess,
  addCustomAppPath,
  appMode,
  apps,
  connections,
  connectionsPaused,
  createFilterRule,
  createPipeGroup,
  deleteAppRule,
  deleteFilterRule,
  deletePipeGroup,
  driverStatus,
  engineRunning,
  exitSettingsView,
  exportConfigSnapshotJson,
  getAppRuntime,
  globalBypass,
  globalExpiresAt,
  helperInstalled,
  importConfigSnapshotJson,
  moveRulePriority,
  navigateTab,
  nowTickMs,
  openAppDetail,
  openPipeDetail,
  openRuleDetail,
  pipes,
  popNavBack,
  preferences,
  pushToast,
  refreshRunningProcesses,
  resetAllPreferences,
  rules,
  runningProcesses,
  searchQuery,
  selectedAppId,
  selectedPipeId,
  selectedRuleId,
  setEngineStateDirect,
  setItemCountdown,
  settingsActiveSection,
  switchAppMode,
  systemLiveDownBps,
  systemLiveUpBps,
  updateAppRule,
  updateFilterRule,
  updatePipeGroup,
  updatePreferences,
  windowVisible,
} from "../miowireStore";
import {
  captureCategory,
  captureHostFilter,
  captureProcessFilter,
  captureSearch,
  selectCaptureFlowAction,
  selectedFlowId,
  updateCaptureUiPrefs,
  type CaptureCategory,
} from "../captureStore";
import {
  activeApiRequestTab,
  activeApiResponseTab,
  activeApiTabId,
  apiActiveEnvId,
  apiAutoCookies,
  apiEnvironments,
  apiFolders,
  apiGlobalVars,
  apiRecordToCapture,
  apiSavedRequests,
  apiSidebarSearch,
  apiSidebarSection,
  apiSplitAxis,
  apiTabs,
  openSavedRequestInTab,
} from "../apiStore";
import { updateLocals } from "../localsStore";
import {
  cloneDirectionalPipe,
  defaultDirectionalPipe,
  defaultVisualDraft,
  evaluateConnectionTrace,
  evaluateRuleAgainstConnections,
  formatPipeSummary,
  resolveBindingPipe,
  validateExpression,
} from "../ruleEngine";
import type {
  ApiRequestTabId,
  ApiResponseTabId,
  ApiSidebarSection,
  ApiSplitAxis,
} from "../../types/api";
import type {
  AppPreferences,
  AppRule,
  ChildBucketMode,
  FilterRule,
  GroupBandwidthMode,
  LiveConnection,
  PipeAction,
  PipeColorRole,
  PipeGroup,
  RuleConflictMode,
} from "../../types/miowire";
import {
  aiRedactCaptureSecrets,
  asOptBool,
  asOptNum,
  asOptString,
  asOptStringArray,
  CapabilityError,
  findAppByArgs,
  findPipeByArgs,
  findRuleByArgs,
  hasAnyKey,
  INLINE_PIPE_KEYS,
  type JsonObj,
  patchDirectionalPipe,
  type PreflightDraft,
  serializeApp,
  serializePipe,
  serializeRule,
} from "./helpers";

export async function dispatchShapingTool(
  tool: string,
  args: JsonObj,
  getApiStatus: () => AgentApiStatus,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  const exec = async (): Promise<unknown> => {
  switch (tool) {
    case "get_status": {
      return {
        appMode: appMode(),
        inSettings: activeTab() === "settings",
        settingsSection: settingsActiveSection(),
        windowVisible: windowVisible(),
        connectionsPaused: connectionsPaused(),
        driverMode: driverStatus().mode,
        driverActive: driverStatus().active,
        engineRunning: engineRunning(),
        globalBypass: globalBypass(),
        globalExpiresAt: globalExpiresAt(),
        helperInstalled: helperInstalled(),
        activeTab: activeTab(),
        liveDownBps: systemLiveDownBps(),
        liveUpBps: systemLiveUpBps(),
        pipeCount: pipes().length,
        enabledPipeCount: pipes().filter((p) => p.enabled).length,
        appCount: apps().length,
        enabledAppCount: apps().filter((a) => a.enabled).length,
        ruleCount: rules().length,
        enabledRuleCount: rules().filter((r) => r.enabled).length,
        connectionCount: connections().length,
        api: getApiStatus(),
      };
    }

    case "set_engine_state": {
      const running = asOptBool(args, "engine_running", "engineRunning");
      const bypass = asOptBool(args, "global_bypass", "globalBypass");
      const hasCountdown = hasAnyKey(args, ["countdown_minutes", "countdownMinutes"]);
      const rawMins = hasCountdown ? (args.countdown_minutes ?? args.countdownMinutes) : undefined;
      const countdownMinutes =
        rawMins === undefined
          ? undefined
          : rawMins === null
            ? null
            : Math.max(1, Math.round(Number(rawMins)));
      setEngineStateDirect({
        running,
        globalBypass: bypass,
        ...(countdownMinutes !== undefined ? { countdownMinutes } : {}),
      });
      pushToast({
        title: "AI 已更新全局引擎状态",
        description: `${engineRunning() ? "运行中" : "已停止"} · ${globalBypass() ? "控流已暂停" : "控流生效"}`,
        tone: "info",
      });
      return {
        engineRunning: engineRunning(),
        globalBypass: globalBypass(),
        globalExpiresAt: globalExpiresAt(),
        driverActive: driverStatus().active,
        driverMode: driverStatus().mode,
      };
    }

    case "get_preferences": {
      return preferences();
    }

    case "update_preferences": {
      const patch: Partial<AppPreferences> = {};
      const lang = asOptString(args, "language");
      if (lang === "zh-CN" || lang === "en-US") patch.language = lang;
      const app = asOptString(args, "appearance");
      if (app === "system" || app === "light" || app === "dark") patch.appearance = app;
      const accent = asOptString(args, "accentColor", "accent_color");
      if (
        accent === "blue" ||
        accent === "graphite" ||
        accent === "purple" ||
        accent === "orange" ||
        accent === "green"
      ) {
        patch.accentColor = accent;
      }
      const backdrop = asOptString(args, "windowBackdrop", "window_backdrop");
      if (backdrop === "auto" || backdrop === "mica" || backdrop === "acrylic" || backdrop === "none") {
        patch.windowBackdrop = backdrop;
      }
      const mirror = asOptString(args, "updateMirror", "update_mirror");
      if (mirror === "ghproxy" || mirror === "official") patch.updateMirror = mirror;
      const minTray = asOptBool(args, "minimizeToTray", "minimize_to_tray");
      if (minTray !== undefined) patch.minimizeToTray = minTray;
      const sidebarCollapsed = asOptBool(args, "sidebarCollapsed", "sidebar_collapsed");
      if (sidebarCollapsed !== undefined) patch.sidebarCollapsed = sidebarCollapsed;
      const bLan = asOptBool(args, "bypassLan", "bypass_lan");
      if (bLan !== undefined) patch.bypassLan = bLan;
      const bLoopback = asOptBool(args, "bypassLoopback", "bypass_loopback");
      if (bLoopback !== undefined) patch.bypassLoopback = bLoopback;
      const bDns = asOptBool(args, "bypassDns", "bypass_dns");
      if (bDns !== undefined) patch.bypassDns = bDns;
      const queueMb = asOptNum(args, "maxQueueMb", "max_queue_mb");
      if (queueMb !== undefined) patch.maxQueueMb = Math.max(16, Math.min(512, Math.round(queueMb)));
      const confirm = asOptBool(args, "confirmDangerousRules", "confirm_dangerous_rules");
      if (confirm !== undefined) patch.confirmDangerousRules = confirm;
      const defConflict = asOptString(args, "defaultConflictMode", "default_conflict_mode");
      if (defConflict === "override" || defConflict === "stack") patch.defaultConflictMode = defConflict;

      if (Object.keys(patch).length > 0) {
        updatePreferences(patch);
      }

      const winVis = asOptBool(args, "windowVisible", "window_visible");
      if (winVis !== undefined) windowVisible.set(winVis);
      const connPaused = asOptBool(args, "connectionsPaused", "connections_paused");
      if (connPaused !== undefined) connectionsPaused.set(connPaused);

      const capUiRaw = (args.capture_ui_prefs ?? args.captureUiPrefs) as JsonObj | undefined;
      if (capUiRaw && typeof capUiRaw === "object" && !Array.isArray(capUiRaw)) {
        const capPatch: Record<string, unknown> = {};
        if (capUiRaw.splitAxis === "horizontal" || capUiRaw.splitAxis === "vertical") capPatch.splitAxis = capUiRaw.splitAxis;
        if (capUiRaw.viewMode === "sequence" || capUiRaw.viewMode === "tree") capPatch.viewMode = capUiRaw.viewMode;
        if (capUiRaw.inspectorMode === "split" || capUiRaw.inspectorMode === "tabs") capPatch.inspectorMode = capUiRaw.inspectorMode;
        if (typeof capUiRaw.searchBody === "boolean") capPatch.searchBody = capUiRaw.searchBody;
        if (typeof capUiRaw.inspectorSize === "number") capPatch.inspectorSize = capUiRaw.inspectorSize;
        if (Object.keys(capPatch).length > 0) {
          updateCaptureUiPrefs(capPatch);
        }
        if (typeof capUiRaw.search === "string") captureSearch.set(capUiRaw.search);
        if (typeof capUiRaw.category === "string") captureCategory.set(capUiRaw.category as CaptureCategory);
        if (typeof capUiRaw.hostFilter === "string") captureHostFilter.set(capUiRaw.hostFilter);
        if (typeof capUiRaw.processFilter === "string") captureProcessFilter.set(capUiRaw.processFilter);
      }

      const apiUiRaw = (args.api_ui_prefs ?? args.apiUiPrefs) as JsonObj | undefined;
      if (apiUiRaw && typeof apiUiRaw === "object" && !Array.isArray(apiUiRaw)) {
        let localChanged = false;
        if (apiUiRaw.sidebarSection === "collections" || apiUiRaw.sidebarSection === "history") {
          apiSidebarSection.set(apiUiRaw.sidebarSection as ApiSidebarSection);
        }
        if (typeof apiUiRaw.sidebarSearch === "string") apiSidebarSearch.set(apiUiRaw.sidebarSearch);
        if (apiUiRaw.splitAxis === "horizontal" || apiUiRaw.splitAxis === "vertical") {
          apiSplitAxis.set(apiUiRaw.splitAxis as ApiSplitAxis);
          localChanged = true;
        }
        if (typeof apiUiRaw.recordToCapture === "boolean") {
          apiRecordToCapture.set(apiUiRaw.recordToCapture);
          localChanged = true;
        }
        if (typeof apiUiRaw.autoCookies === "boolean") {
          apiAutoCookies.set(apiUiRaw.autoCookies);
          localChanged = true;
        }
        if (typeof apiUiRaw.activeRequestTab === "string") {
          activeApiRequestTab.set(apiUiRaw.activeRequestTab as ApiRequestTabId);
        }
        if (typeof apiUiRaw.activeResponseTab === "string") {
          activeApiResponseTab.set(apiUiRaw.activeResponseTab as ApiResponseTabId);
        }
        if (localChanged) {
          updateLocals({
            apiUi: {
              splitAxis: apiSplitAxis(),
              requestPaneSize: 0,
              recordToCapture: apiRecordToCapture(),
              autoCookies: apiAutoCookies(),
            },
          });
        }
      }

      pushToast({ title: "AI 已更新偏好设置", tone: "info" });
      return {
        ...preferences(),
        preferences: preferences(),
        windowVisible: windowVisible(),
        connectionsPaused: connectionsPaused(),
      };
    }

    case "navigate_ui": {
      if (asOptBool(args, "back")) {
        popNavBack();
      }
      const winVis = asOptBool(args, "window_visible", "windowVisible");
      if (winVis !== undefined) windowVisible.set(winVis);

      const searchStr = asOptString(args, "search_query", "searchQuery");
      if (searchStr !== undefined) searchQuery.set(searchStr);

      const mode = asOptString(args, "mode");
      if (mode !== undefined) {
        if (mode !== "shaping" && mode !== "capture" && mode !== "api") {
          throw new CapabilityError(400, "validation_error", "`mode` 仅支持 shaping | capture | api");
        }
        switchAppMode(mode);
      }

      const shapingTabRaw = asOptString(args, "shaping_tab", "shapingTab");
      if (shapingTabRaw !== undefined) {
        const mapped = shapingTabRaw === "diagnostics" || shapingTabRaw === "logs" ? "connections" : shapingTabRaw;
        if (
          mapped !== "overview" &&
          mapped !== "pipes" &&
          mapped !== "apps" &&
          mapped !== "rules" &&
          mapped !== "connections"
        ) {
          throw new CapabilityError(400, "validation_error", "`shaping_tab` 仅支持 overview | pipes | apps | rules | connections");
        }
        navigateTab(mapped);
      }

      const detailKind = asOptString(args, "detail_kind", "detailKind");
      const detailId = asOptString(args, "detail_id", "detailId")?.trim();
      if (detailKind !== undefined) {
        if (!detailId) throw new CapabilityError(400, "validation_error", "打开详情页需要提供 `detail_id`");
        if (detailKind === "pipe") {
          if (!pipes().some((p) => p.id === detailId)) throw new CapabilityError(404, "resource_not_found", `未找到管道 ${detailId}`);
          switchAppMode("shaping");
          openPipeDetail(detailId);
        } else if (detailKind === "app") {
          if (!apps().some((a) => a.id === detailId)) throw new CapabilityError(404, "resource_not_found", `未找到应用 ${detailId}`);
          switchAppMode("shaping");
          openAppDetail(detailId);
        } else if (detailKind === "rule") {
          if (!rules().some((r) => r.id === detailId)) throw new CapabilityError(404, "resource_not_found", `未找到规则 ${detailId}`);
          openRuleDetail(detailId);
        } else {
          throw new CapabilityError(400, "validation_error", "`detail_kind` 仅支持 pipe | app | rule");
        }
      }

      const capFlowId = asOptNum(args, "capture_flow_id", "captureFlowId");
      if (capFlowId !== undefined) {
        const flowId = Math.round(capFlowId);
        if (!CaptureProxy.getFlowDetail(flowId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${flowId}`);
        }
        switchAppMode("capture");
        selectCaptureFlowAction(flowId);
      }

      const apiReqId = asOptString(args, "api_request_id", "apiRequestId")?.trim();
      if (apiReqId !== undefined) {
        if (!apiSavedRequests().some((r) => r.id === apiReqId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到已保存接口 ${apiReqId}`);
        }
        switchAppMode("api");
        openSavedRequestInTab(apiReqId);
      }

      const apiTabId = asOptString(args, "api_tab_id", "apiTabId")?.trim();
      if (apiTabId !== undefined) {
        if (!apiTabs().some((t) => t.tabId === apiTabId)) {
          throw new CapabilityError(404, "resource_not_found", `未找到接口标签页 ${apiTabId}`);
        }
        switchAppMode("api");
        activeApiTabId.set(apiTabId);
      }

      const apiReqTab = asOptString(args, "api_request_tab", "apiRequestTab");
      if (apiReqTab !== undefined) activeApiRequestTab.set(apiReqTab as ApiRequestTabId);
      const apiRespTab = asOptString(args, "api_response_tab", "apiResponseTab");
      if (apiRespTab !== undefined) activeApiResponseTab.set(apiRespTab as ApiResponseTabId);
      const apiSideSec = asOptString(args, "api_sidebar_section", "apiSidebarSection");
      if (apiSideSec === "collections" || apiSideSec === "history") {
        apiSidebarSection.set(apiSideSec);
      }

      const rawSettingsSection = asOptString(args, "settings_section", "settingsSection");
      if (rawSettingsSection !== undefined) {
        const sec = rawSettingsSection === "proxy" ? "capture" : rawSettingsSection;
        if (sec !== "general" && sec !== "engine" && sec !== "capture" && sec !== "ai" && sec !== "data") {
          throw new CapabilityError(400, "validation_error", "`settings_section` 仅支持 general | engine | capture | ai | data");
        }
        settingsActiveSection.set(sec);
      }
      const inSettings = asOptBool(args, "in_settings", "inSettings");
      if (inSettings === true || (inSettings === undefined && rawSettingsSection !== undefined)) {
        navigateTab("settings");
      } else if (inSettings === false) {
        exitSettingsView();
      }

      return {
        app_mode: appMode(),
        active_tab: activeTab(),
        in_settings: activeTab() === "settings",
        settings_section: settingsActiveSection(),
        window_visible: windowVisible(),
        selected_pipe_id: selectedPipeId(),
        selected_app_id: selectedAppId(),
        selected_rule_id: selectedRuleId(),
        selected_capture_flow_id: selectedFlowId(),
        active_api_tab_id: activeApiTabId(),
        api_sidebar_section: apiSidebarSection(),
      };
    }

    case "list_pipes": {
      return pipes().map(serializePipe);
    }

    case "create_pipe": {
      const name = asOptString(args, "name")?.trim();
      if (!name) throw new Error("缺少管道名称 `name`");
      const prevSelected = selectedPipeId();
      const blank = defaultDirectionalPipe();
      const configuredPipe = patchDirectionalPipe(blank, args);

      const created = createPipeGroup(configuredPipe, name);
      if (selectedPipeId() !== prevSelected) {
        selectedPipeId.set(prevSelected);
      }

      const desc = asOptString(args, "description");
      const enabled = asOptBool(args, "enabled");
      const bwMode = asOptString(args, "bandwidth_mode", "bandwidthMode");
      const color = asOptString(args, "color_role", "colorRole");

      updatePipeGroup(created.id, (prev) => ({
        ...prev,
        description: desc ?? `由 AI 创建 · ${formatPipeSummary(configuredPipe)}`,
        enabled: enabled ?? true,
        bandwidthMode: bwMode === "shared" ? "shared" : "perMember",
        colorRole:
          color === "primary" ||
          color === "success" ||
          color === "warning" ||
          color === "destructive" ||
          color === "chart-5"
            ? (color as PipeColorRole)
            : "primary",
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("pipe", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalPipe = pipes().find((p) => p.id === created.id)!;
      pushToast({
        title: `AI 已创建管道「${finalPipe.name}」`,
        description: formatPipeSummary(finalPipe.pipe),
        tone: "success",
      });
      return serializePipe(finalPipe);
    }

    case "update_pipe": {
      const target = findPipeByArgs(args);
      if (!target) throw new Error("未找到指定管道（请提供正确的 pipe_id 或 pipe_name）");

      const newName = asOptString(args, "name")?.trim();
      const desc = asOptString(args, "description");
      const enabled = asOptBool(args, "enabled");
      const bwMode = asOptString(args, "bandwidth_mode", "bandwidthMode");
      const color = asOptString(args, "color_role", "colorRole");
      const nextPipe = hasAnyKey(args, INLINE_PIPE_KEYS)
        ? patchDirectionalPipe(target.pipe, args)
        : target.pipe;

      updatePipeGroup(target.id, (prev) => ({
        ...prev,
        name: newName || prev.name,
        description: desc ?? prev.description,
        enabled: enabled ?? prev.enabled,
        bandwidthMode:
          bwMode === "shared" || bwMode === "perMember"
            ? (bwMode as GroupBandwidthMode)
            : prev.bandwidthMode,
        colorRole:
          color === "primary" ||
          color === "success" ||
          color === "warning" ||
          color === "destructive" ||
          color === "chart-5"
            ? (color as PipeColorRole)
            : prev.colorRole,
        pipe: nextPipe,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("pipe", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = pipes().find((p) => p.id === target.id)!;
      pushToast({
        title: `AI 已更新管道「${updated.name}」`,
        description: formatPipeSummary(updated.pipe),
        tone: "info",
      });
      return serializePipe(updated);
    }

    case "delete_pipe": {
      const target = findPipeByArgs(args);
      if (!target) throw new Error("未找到要删除的管道");
      deletePipeGroup(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_apps": {
      return apps().map(serializeApp);
    }

    case "list_running_processes": {
      const refresh = asOptBool(args, "refresh") ?? runningProcesses().length === 0;
      if (refresh) {
        await refreshRunningProcesses();
      }
      const q = (asOptString(args, "query") ?? "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(200, Math.round(asOptNum(args, "limit") ?? 50)));
      return runningProcesses()
        .filter(
          (p) =>
            !q ||
            p.name.toLowerCase().includes(q) ||
            p.exePath.toLowerCase().includes(q) ||
            String(p.pid).includes(q),
        )
        .slice(0, limit);
    }

    case "add_app": {
      const name = asOptString(args, "name", "app_name")?.trim();
      const exePathArg = asOptString(args, "exe_path", "exePath")?.trim();
      if (!name && !exePathArg) {
        throw new Error("请提供应用名 `name`（如 chrome.exe）或 `exe_path`");
      }

      const upsert = asOptBool(args, "upsert") ?? true;
      const existing = upsert
        ? apps().find(
            (a) =>
              (name && a.name.toLowerCase() === name.toLowerCase()) ||
              (exePathArg && a.exePath.toLowerCase() === exePathArg.toLowerCase()),
          ) ?? null
        : null;

      let boundPipe: PipeGroup | null = null;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        boundPipe = findPipeByArgs(args);
        if (!boundPipe && args.pipe_id !== null && args.pipe_name !== null) {
          throw new Error("指定的绑定管道不存在");
        }
      }

      if (existing) {
        const updatedRes = await dispatchShapingTool("update_app", { ...args, app_id: existing.id }, getApiStatus);
        if (updatedRes.handled) return updatedRes.value;
      }

      const isWildcard =
        asOptBool(args, "is_wildcard", "isWildcard") ??
        Boolean(exePathArg?.includes("*") || name?.includes("*"));

      let created: AppRule;
      if (!exePathArg || (!exePathArg.includes("\\") && !exePathArg.includes("/") && !isWildcard)) {
        const matchedProc = runningProcesses().find(
          (p) => p.name.toLowerCase() === (name ?? exePathArg ?? "").toLowerCase(),
        );
        created = addAppFromProcess(
          matchedProc ?? {
            name: name ?? exePathArg!,
            exePath: exePathArg ?? name!,
            pid: 0,
            childCount: 0,
          },
          boundPipe?.id ?? null,
          { openDetail: false },
        );
      } else {
        created = addCustomAppPath(exePathArg, isWildcard, boundPipe?.id ?? null, {
          openDetail: false,
        });
      }

      const includeChildren = asOptBool(args, "include_children", "includeChildren");
      const childMode = asOptString(args, "child_bucket_mode", "childBucketMode");
      const enabled = asOptBool(args, "enabled");
      const hasInline = hasAnyKey(args, INLINE_PIPE_KEYS);

      const inlineBase = hasInline
        ? cloneDirectionalPipe(
            created.binding.kind === "custom"
              ? created.binding.pipe
              : boundPipe
                ? boundPipe.pipe
                : defaultDirectionalPipe(),
          )
        : null;
      const customPipe = inlineBase ? patchDirectionalPipe(inlineBase, args) : null;

      updateAppRule(created.id, (prev) => ({
        ...prev,
        enabled: enabled ?? prev.enabled,
        includeChildren: includeChildren ?? prev.includeChildren,
        childBucketMode:
          childMode === "perProcess" || childMode === "sharedWithParent"
            ? (childMode as ChildBucketMode)
            : prev.childBucketMode,
        binding: customPipe
          ? { kind: "custom", pipe: customPipe }
          : boundPipe
            ? { kind: "followPipeGroup" }
            : prev.binding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("app", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalApp = apps().find((a) => a.id === created.id)!;
      pushToast({
        title: `AI 已配置应用 ${finalApp.name}`,
        description: serializeApp(finalApp).effectiveSummary,
        tone: "success",
      });
      return serializeApp(finalApp);
    }

    case "update_app": {
      const target = findAppByArgs(args);
      if (!target) throw new Error("未找到指定应用规则");

      const enabled = asOptBool(args, "enabled");
      const includeChildren = asOptBool(args, "include_children", "includeChildren");
      const childMode = asOptString(args, "child_bucket_mode", "childBucketMode");
      const followPipe = asOptBool(args, "follow_pipe", "followPipe");

      let nextGroupId = target.pipeGroupId;
      let nextBinding = target.binding;

      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        if (args.pipe_id === null || args.pipe_name === null) {
          nextGroupId = null;
          if (nextBinding.kind !== "custom") {
            const curEff =
              resolveBindingPipe(
                target.binding,
                pipes(),
                target.pipeGroupId ? pipes().find((p) => p.id === target.pipeGroupId) ?? null : null,
              ).pipe ?? defaultDirectionalPipe();
            nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(curEff) };
          }
        } else {
          const boundPipe = findPipeByArgs(args);
          if (!boundPipe) throw new Error("指定的管道不存在");
          nextGroupId = boundPipe.id;
          nextBinding = { kind: "followPipeGroup" };
        }
      } else if (followPipe === true && nextGroupId) {
        nextBinding = { kind: "followPipeGroup" };
      }

      if (hasAnyKey(args, INLINE_PIPE_KEYS)) {
        const seed =
          nextBinding.kind === "custom"
            ? nextBinding.pipe
            : resolveBindingPipe(
                nextBinding,
                pipes(),
                nextGroupId ? pipes().find((p) => p.id === nextGroupId) ?? null : null,
              ).pipe ?? defaultDirectionalPipe();
        nextBinding = { kind: "custom", pipe: patchDirectionalPipe(seed, args) };
      }

      updateAppRule(target.id, (prev) => ({
        ...prev,
        enabled: enabled ?? prev.enabled,
        includeChildren: includeChildren ?? prev.includeChildren,
        childBucketMode:
          childMode === "perProcess" || childMode === "sharedWithParent"
            ? (childMode as ChildBucketMode)
            : prev.childBucketMode,
        pipeGroupId: nextGroupId,
        binding: nextBinding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("app", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = apps().find((a) => a.id === target.id)!;
      pushToast({
        title: `AI 已更新应用 ${updated.name}`,
        description: serializeApp(updated).effectiveSummary,
        tone: "info",
      });
      return serializeApp(updated);
    }

    case "delete_app": {
      const target = findAppByArgs(args);
      if (!target) throw new Error("未找到要删除的应用");
      deleteAppRule(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_rules": {
      return [...rules()].sort((a, b) => a.priority - b.priority).map(serializeRule);
    }

    case "validate_expression": {
      const expr = asOptString(args, "expression")?.trim() ?? "";
      const v = validateExpression(expr);
      let matchedConnections = 0;
      if (v.valid && connections().length > 0) {
        matchedConnections = evaluateRuleAgainstConnections(v.normalized, connections()).filter(
          Boolean,
        ).length;
      }
      return {
        valid: v.valid,
        error: v.error ?? null,
        errorCol: v.errorCol,
        fieldCount: v.fieldCount,
        normalized: v.normalized,
        canRepresentInVisual: v.canRepresentInVisual,
        visualReason: v.visualReason ?? null,
        matchedConnections,
        totalConnections: connections().length,
      };
    }

    case "create_rule": {
      const name = asOptString(args, "name")?.trim();
      const exprRaw = asOptString(args, "expression")?.trim();
      if (!name) throw new Error("缺少规则名称 `name`");
      if (!exprRaw) throw new Error("缺少 Wirefilter 表达式 `expression`");

      const val = validateExpression(exprRaw);
      if (!val.valid) {
        throw new Error(`Wirefilter 表达式校验失败（第 ${val.errorCol} 列）: ${val.error}`);
      }

      let boundPipe: PipeGroup | null = null;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        boundPipe = findPipeByArgs(args);
        if (!boundPipe && args.pipe_id !== null && args.pipe_name !== null) {
          throw new Error("指定的绑定管道不存在");
        }
      }

      const conflictRaw = asOptString(args, "conflict_mode", "conflictMode");
      const conflictMode: RuleConflictMode =
        conflictRaw === "stack" || conflictRaw === "override"
          ? conflictRaw
          : preferences().defaultConflictMode;

      const prevSelected = selectedRuleId();
      const visualDraft = val.canRepresentInVisual && val.visualDraft ? val.visualDraft : defaultVisualDraft();
      const mode = val.canRepresentInVisual && val.visualDraft ? "visual" : "expression";

      const created = createFilterRule({
        name,
        mode,
        conflictMode,
        draft: visualDraft,
        expression: val.normalized,
        pipeId: boundPipe?.id,
      });
      if (selectedRuleId() !== prevSelected) {
        selectedRuleId.set(prevSelected);
      }

      const enabled = asOptBool(args, "enabled");
      const hasInline = hasAnyKey(args, INLINE_PIPE_KEYS);
      let customBinding: FilterRule["binding"] | undefined;
      if (hasInline || args.pipe_id === null || args.pipe_name === null) {
        const blank = defaultDirectionalPipe();
        customBinding = { kind: "custom", pipe: patchDirectionalPipe(blank, args) };
      }

      updateFilterRule(created.id, (prev) => ({
        ...prev,
        enabled: enabled ?? true,
        binding: customBinding ?? prev.binding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("rule", created.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const finalRule = rules().find((r) => r.id === created.id)!;
      pushToast({
        title: `AI 已创建规则 #${finalRule.priority}「${finalRule.name}」`,
        description: finalRule.expression,
        tone: "success",
      });
      return serializeRule(finalRule);
    }

    case "update_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到指定规则（请提供正确的 rule_id 或 name）");

      const newName = asOptString(args, "new_name", "newName")?.trim();
      const enabled = asOptBool(args, "enabled");
      const conflictRaw = asOptString(args, "conflict_mode", "conflictMode");
      const exprRaw = asOptString(args, "expression")?.trim();

      let nextExpr = target.expression;
      let nextMode = target.mode;
      let nextDraft = target.visualDraft;

      if (exprRaw !== undefined) {
        if (!exprRaw) throw new Error("`expression` 不能为空");
        const val = validateExpression(exprRaw);
        if (!val.valid) {
          throw new Error(`Wirefilter 表达式校验失败（第 ${val.errorCol} 列）: ${val.error}`);
        }
        nextExpr = val.normalized;
        if (val.canRepresentInVisual && val.visualDraft) {
          nextDraft = val.visualDraft;
          nextMode = "visual";
        } else {
          nextMode = "expression";
        }
      }

      let nextBinding = target.binding;
      if (hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"])) {
        if (args.pipe_id === null || args.pipe_name === null) {
          const curEff =
            resolveBindingPipe(target.binding, pipes(), null).pipe ??
            defaultDirectionalPipe();
          nextBinding = { kind: "custom", pipe: cloneDirectionalPipe(curEff) };
        } else {
          const boundPipe = findPipeByArgs(args);
          if (!boundPipe) throw new Error("指定的管道不存在");
          nextBinding = { kind: "pipeRef", pipeId: boundPipe.id };
        }
      }
      if (hasAnyKey(args, INLINE_PIPE_KEYS)) {
        const curEff =
          nextBinding.kind === "custom"
            ? nextBinding.pipe
            : resolveBindingPipe(nextBinding, pipes(), null).pipe ??
              defaultDirectionalPipe();
        nextBinding = { kind: "custom", pipe: patchDirectionalPipe(curEff, args) };
      }

      updateFilterRule(target.id, (prev) => ({
        ...prev,
        name: newName || prev.name,
        enabled: enabled ?? prev.enabled,
        expression: nextExpr,
        mode: nextMode,
        visualDraft: nextDraft,
        conflictMode:
          conflictRaw === "override" || conflictRaw === "stack" ? conflictRaw : prev.conflictMode,
        binding: nextBinding,
      }));

      if (Object.prototype.hasOwnProperty.call(args, "countdown_minutes")) {
        const mins = args.countdown_minutes;
        setItemCountdown("rule", target.id, mins === null ? null : Math.max(1, Math.round(Number(mins))));
      }

      const updated = rules().find((r) => r.id === target.id)!;
      pushToast({
        title: `AI 已更新规则 #${updated.priority}「${updated.name}」`,
        tone: "info",
      });
      return serializeRule(updated);
    }

    case "reorder_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到指定规则");
      const desired = Math.max(1, Math.min(rules().length, Math.round(asOptNum(args, "priority") ?? 1)));
      const sorted = [...rules()].sort((a, b) => a.priority - b.priority);
      const curIdx = sorted.findIndex((r) => r.id === target.id);
      if (curIdx >= 0 && desired - 1 !== curIdx) {
        const step = desired - 1 > curIdx ? 1 : -1;
        const moves = Math.abs(desired - 1 - curIdx);
        for (let i = 0; i < moves; i += 1) {
          moveRulePriority(target.id, step);
        }
      }
      const updated = rules().find((r) => r.id === target.id)!;
      pushToast({ title: `AI 已调整规则「${updated.name}」优先级为 #${updated.priority}`, tone: "info" });
      return serializeRule(updated);
    }

    case "delete_rule": {
      const target = findRuleByArgs(args);
      if (!target) throw new Error("未找到要删除的规则");
      deleteFilterRule(target.id);
      return { deletedId: target.id, name: target.name };
    }

    case "list_connections": {
      const appFilter = (asOptString(args, "app") ?? "").trim().toLowerCase();
      const addrFilter = (asOptString(args, "remote_addr", "remoteAddr") ?? "").trim();
      const portFilter = asOptNum(args, "remote_port", "remotePort");
      const exprFilter = asOptString(args, "expression")?.trim();
      const limit = Math.max(1, Math.min(200, Math.round(asOptNum(args, "limit") ?? 50)));

      let list = connections();
      if (exprFilter) {
        const v = validateExpression(exprFilter);
        if (!v.valid) throw new Error(`过滤表达式无效: ${v.error}`);
        const mask = evaluateRuleAgainstConnections(v.normalized, list);
        list = list.filter((_, i) => Boolean(mask[i]));
      }
      const filtered = list
        .filter((c) => {
          if (appFilter && !c.appName.toLowerCase().includes(appFilter)) return false;
          if (addrFilter && !c.remoteAddr.includes(addrFilter)) return false;
          if (portFilter !== undefined && c.remotePort !== portFilter) return false;
          return true;
        })
        .slice(0, limit);

      return filtered.map((c) => {
        const evalRes = evaluateConnectionTrace(
          c,
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        );
        return {
          ...c,
          evaluation: {
            blocked: evalRes.blocked,
            effectiveLabel: evalRes.effectiveLabel,
            effectiveDownCapBps: evalRes.effectiveDownCapBps,
            effectiveUpCapBps: evalRes.effectiveUpCapBps,
            effectiveLatencyMs: evalRes.effectiveLatencyMs,
            effectiveLossPct: evalRes.effectiveLossPct,
          },
        };
      });
    }

    case "trace_connection": {
      const connId = asOptString(args, "connection_id", "connectionId");
      let targetConn: LiveConnection | null = connId
        ? connections().find((c) => c.id === connId) ?? null
        : null;

      if (!targetConn) {
        const appName = asOptString(args, "app_name", "appName");
        const remoteAddr = asOptString(args, "remote_addr", "remoteAddr");
        const remotePort = asOptNum(args, "remote_port", "remotePort");
        if (!appName || !remoteAddr || remotePort === undefined) {
          throw new Error("请提供有效 `connection_id`，或提供 `{ app_name, remote_addr, remote_port }`");
        }
        const protoRaw = (asOptString(args, "protocol") ?? "TCP").toUpperCase();
        const protocol = protoRaw === "UDP" || protoRaw === "ICMP" ? protoRaw : "TCP";
        targetConn = {
          id: "synthetic",
          appName,
          exePath: appName,
          pid: 0,
          parentAppName: asOptString(args, "parent_app_name", "parentAppName") ?? null,
          protocol,
          localAddr: asOptString(args, "local_addr", "localAddr") ?? "127.0.0.1",
          localPort: Math.round(asOptNum(args, "local_port", "localPort") ?? 50000),
          remoteAddr,
          remotePort: Math.round(remotePort),
          remoteDomain: asOptString(args, "remote_domain", "remoteDomain") ?? null,
          isLan:
            asOptBool(args, "is_lan", "isLan") ??
            /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(remoteAddr),
          isDns: remotePort === 53,
          direction: asOptString(args, "direction") === "inbound" ? "inbound" : "outbound",
          demandDownBps: 0,
          demandUpBps: 0,
          liveDownBps: 0,
          liveUpBps: 0,
          injectedDelayedPkts: 0,
          injectedLostPkts: 0,
        };
      }

      return {
        connection: targetConn,
        trace: evaluateConnectionTrace(
          targetConn,
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        ),
      };
    }

    case "export_config": {
      const scope = asOptString(args, "scope") ?? "all";
      if (scope !== "all" && scope !== "shaping" && scope !== "api") {
        throw new CapabilityError(400, "validation_error", "`scope` 仅支持 all | shaping | api");
      }
      const redact = aiRedactCaptureSecrets();
      const apiWorkspace = {
        folders: apiFolders(),
        requests: apiSavedRequests(),
        activeEnvId: apiActiveEnvId(),
        environments: redact
          ? apiEnvironments().map((e) => ({
              ...e,
              variables: e.variables.map((v) => ({ ...v, value: v.secret ? "***" : v.value })),
            }))
          : apiEnvironments(),
        globalVars: redact
          ? apiGlobalVars().map((v) => ({ ...v, value: v.secret ? "***" : v.value }))
          : apiGlobalVars(),
      };
      if (scope === "api") {
        return {
          exportedAt: nowTickMs(),
          scope,
          api_workspace: apiWorkspace,
        };
      }
      return {
        exportedAt: nowTickMs(),
        scope,
        preferences: preferences(),
        pipes: pipes().map(serializePipe),
        apps: apps().map(serializeApp),
        rules: rules().map(serializeRule),
        shaping_snapshot_json: exportConfigSnapshotJson(),
        ...(scope === "all" ? { api_workspace: apiWorkspace } : {}),
      };
    }

    case "import_config": {
      const action = asOptString(args, "action") ?? "import_shaping";
      if (action === "reset_preferences") {
        resetAllPreferences();
        return { ok: true, action, preferences: preferences(), message: "已重置全部偏好设置" };
      }
      if (action !== "import_shaping") {
        throw new CapabilityError(400, "validation_error", "`action` 仅支持 import_shaping | reset_preferences");
      }
      const rawJson = asOptString(args, "config_json", "configJson");
      if (!rawJson?.trim()) {
        throw new CapabilityError(400, "validation_error", "缺少配置快照 `config_json`");
      }
      const res = importConfigSnapshotJson(rawJson);
      if (!res.ok) {
        throw new CapabilityError(400, "validation_error", res.message);
      }
      return { ok: true, action, message: res.message };
    }
    default:
      return NOT_HANDLED;
  }
  };
  const res = await exec();
  return res === NOT_HANDLED ? { handled: false } : { handled: true, value: res };
}

const NOT_HANDLED = Symbol("not_handled");

export function preflightShapingTool(tool: string, args: JsonObj, ctx: PreflightDraft): boolean {
  const { wouldChange, warnings } = ctx;
  const checkPipeBindingIfGiven = () => {
    if (
      hasAnyKey(args, ["pipe_id", "pipeId", "pipe_name", "pipeName"]) &&
      args.pipe_id !== null &&
      args.pipe_name !== null
    ) {
      const p = findPipeByArgs(args);
      if (!p) throw new CapabilityError(404, "resource_not_found", "指定的绑定管道不存在");
    }
  };
  let mutating = ctx.mutating;
  let dangerous = ctx.dangerous;
  let handled = true;
  switch (tool) {
    case "get_status":
    case "get_preferences":
    case "list_pipes":
    case "list_apps":
    case "list_running_processes":
    case "list_rules":
    case "export_config":
      break;

    case "set_engine_state": {
      mutating = true;
      const running = asOptBool(args, "engine_running", "engineRunning");
      const bypass = asOptBool(args, "global_bypass", "globalBypass");
      if (running === false || bypass === true) {
        dangerous = true;
        warnings.push("停止引擎或开启全局直通将暂时解除所有活跃控流与弱网限制");
      }
      wouldChange.push("更新全局控流引擎 / 直通状态");
      break;
    }

    case "update_preferences": {
      mutating = true;
      const queueMb = asOptNum(args, "maxQueueMb", "max_queue_mb");
      if (queueMb !== undefined && (queueMb < 16 || queueMb > 512)) {
        warnings.push(`maxQueueMb=${queueMb} 超出推荐范围 16..512，执行时将被钳制`);
      }
      if (args.bypassLoopback === false || args.bypass_loopback === false) {
        warnings.push("关闭本机回环豁免后，127.0.0.1 / ::1 流量将受规则管控（MioWire 自身通信始终受保护）");
      }
      wouldChange.push("更新 MioWire 全局偏好或界面布局设置");
      break;
    }

    case "navigate_ui": {
      mutating = true;
      const detailKind = asOptString(args, "detail_kind", "detailKind");
      const detailId = asOptString(args, "detail_id", "detailId")?.trim();
      if (detailKind !== undefined) {
        if (!detailId) throw new CapabilityError(400, "validation_error", "缺少 `detail_id`");
        const exists =
          (detailKind === "pipe" && pipes().some((p) => p.id === detailId)) ||
          (detailKind === "app" && apps().some((a) => a.id === detailId)) ||
          (detailKind === "rule" && rules().some((r) => r.id === detailId));
        if (!exists) throw new CapabilityError(404, "resource_not_found", `未找到目标 ${detailKind}:${detailId}`);
      }
      const capFlowId = asOptNum(args, "capture_flow_id", "captureFlowId");
      if (capFlowId !== undefined && !CaptureProxy.getFlowDetail(Math.round(capFlowId))) {
        throw new CapabilityError(404, "resource_not_found", `未找到抓包记录 #${Math.round(capFlowId)}`);
      }
      const apiReqId = asOptString(args, "api_request_id", "apiRequestId")?.trim();
      if (apiReqId && !apiSavedRequests().some((r) => r.id === apiReqId)) {
        throw new CapabilityError(404, "resource_not_found", `未找到接口 ${apiReqId}`);
      }
      wouldChange.push("切换 MioWire 模式、导航页签或界面窗口状态");
      break;
    }

    case "import_config": {
      mutating = true;
      dangerous = true;
      const action = asOptString(args, "action") ?? "import_shaping";
      if (action === "reset_preferences") {
        wouldChange.push("恢复全部 MioWire 偏好为默认值");
      } else if (action === "import_shaping") {
        const rawJson = asOptString(args, "config_json", "configJson");
        if (!rawJson?.trim()) throw new CapabilityError(400, "validation_error", "缺少配置快照 `config_json`");
        try {
          const parsed = JSON.parse(rawJson) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("根元素必须是对象");
          }
        } catch (err) {
          throw new CapabilityError(400, "validation_error", `配置 JSON 解析失败: ${String(err)}`);
        }
        wouldChange.push("导入 MioWire 流控配置快照（覆盖现有管道/应用/规则）");
      } else {
        throw new CapabilityError(400, "validation_error", "`action` 仅支持 import_shaping | reset_preferences");
      }
      break;
    }

    case "create_pipe": {
      mutating = true;
      const name = asOptString(args, "name")?.trim();
      if (!name) throw new CapabilityError(400, "validation_error", "缺少管道名称 `name`");
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`创建管道「${name}」`);
      break;
    }

    case "update_pipe": {
      mutating = true;
      const target = findPipeByArgs(args);
      if (!target) {
        throw new CapabilityError(404, "resource_not_found", "未找到指定管道（请提供 pipe_id 或 pipe_name）");
      }
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`更新管道「${target.name}」参数`);
      break;
    }

    case "delete_pipe": {
      mutating = true;
      dangerous = true;
      const target = findPipeByArgs(args);
      if (!target) {
        throw new CapabilityError(404, "resource_not_found", "未找到要删除的管道");
      }
      wouldChange.push(`删除管道「${target.name}」`);
      warnings.push("绑定该管道的应用/规则将无损转为独立自定义参数");
      break;
    }

    case "add_app": {
      mutating = true;
      const name = asOptString(args, "name", "app_name")?.trim();
      const exePath = asOptString(args, "exe_path", "exePath")?.trim();
      if (!name && !exePath) {
        throw new CapabilityError(400, "validation_error", "请提供应用名 `name`（如 chrome.exe）或 `exe_path`");
      }
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block") {
        dangerous = true;
        warnings.push("将对该应用配置阻断策略");
      }
      wouldChange.push(`新增或更新应用「${name ?? exePath}」控流配置`);
      break;
    }

    case "update_app": {
      mutating = true;
      const target = findAppByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定应用规则");
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block") {
        dangerous = true;
        warnings.push("将对该应用配置阻断策略");
      }
      wouldChange.push(`更新应用「${target.name}」配置`);
      break;
    }

    case "delete_app": {
      mutating = true;
      dangerous = true;
      const target = findAppByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到要删除的应用");
      wouldChange.push(`删除应用「${target.name}」`);
      break;
    }

    case "validate_expression": {
      const expr = asOptString(args, "expression")?.trim();
      if (!expr) throw new CapabilityError(400, "validation_error", "缺少过滤表达式 `expression`");
      const v = validateExpression(expr);
      if (!v.valid) {
        throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
      }
      break;
    }

    case "create_rule": {
      mutating = true;
      const name = asOptString(args, "name")?.trim();
      const expr = asOptString(args, "expression")?.trim();
      if (!name) throw new CapabilityError(400, "validation_error", "缺少规则名称 `name`");
      if (!expr) throw new CapabilityError(400, "validation_error", "缺少 Wirefilter 表达式 `expression`");
      const v = validateExpression(expr);
      if (!v.valid) {
        throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
      }
      checkPipeBindingIfGiven();
      if (asOptString(args, "action") === "block" || (asOptNum(args, "loss_pct", "lossPct") ?? 0) >= 90) {
        dangerous = true;
        warnings.push("包含高丢包或阻断策略");
      }
      wouldChange.push(`新建规则「${name}」（${v.normalized}）`);
      break;
    }

    case "update_rule": {
      mutating = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定规则");
      const expr = asOptString(args, "expression")?.trim();
      if (expr !== undefined) {
        if (!expr) throw new CapabilityError(400, "validation_error", "`expression` 不能为空");
        const v = validateExpression(expr);
        if (!v.valid) {
          throw new CapabilityError(400, "validation_error", `Wirefilter 表达式校验失败（第 ${v.errorCol} 列）: ${v.error}`);
        }
      }
      checkPipeBindingIfGiven();
      wouldChange.push(`更新规则「${target.name}」`);
      break;
    }

    case "reorder_rule": {
      mutating = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到指定规则");
      const prio = asOptNum(args, "priority");
      if (prio === undefined) throw new CapabilityError(400, "validation_error", "缺少目标优先级 `priority`");
      wouldChange.push(`调整规则「${target.name}」优先级为 #${Math.round(prio)}`);
      break;
    }

    case "delete_rule": {
      mutating = true;
      dangerous = true;
      const target = findRuleByArgs(args);
      if (!target) throw new CapabilityError(404, "resource_not_found", "未找到要删除的规则");
      wouldChange.push(`删除规则「${target.name}」`);
      break;
    }

    case "list_connections": {
      const expr = asOptString(args, "expression")?.trim();
      if (expr) {
        const v = validateExpression(expr);
        if (!v.valid) {
          throw new CapabilityError(400, "validation_error", `过滤表达式无效: ${v.error}`);
        }
      }
      break;
    }

    case "trace_connection": {
      const connId = asOptString(args, "connection_id", "connectionId");
      if (!connId) {
        const appName = asOptString(args, "app_name", "appName");
        const remoteAddr = asOptString(args, "remote_addr", "remoteAddr");
        const remotePort = asOptNum(args, "remote_port", "remotePort");
        if (!appName || !remoteAddr || remotePort === undefined) {
          throw new CapabilityError(400, "validation_error", "请提供有效 `connection_id`，或 `{ app_name, remote_addr, remote_port }`");
        }
      }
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
