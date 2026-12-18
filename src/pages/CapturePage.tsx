import { Clipboard, Scroll, Text, View, computed, effect, signal } from "nsh";
import { Menu, isAvailable as desktopAvailable, type MenuItem } from "nsh/desktop";
import type { CaptureFlowSummary } from "miowire-native";
import {
  AppleCard,
  AppleDataTable,
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiHelpPopover,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiStatusDot,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  UiTree,
  type DataTableCell,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTableRef,
  type TreeEntry,
  type TreeItem,
  cardSurfaceClass,
  isDark,
  useAccentPalette,
} from "../ui";
import {
  addBypassHostFromCapture,
  breakpointInterceptOpen,
  caDialogOpen,
  captureBreakpointDialogOpen,
  captureBusy,
  captureCategory,
  captureConfig,
  captureFlows,
  captureHostFilter,
  captureProcessFilter,
  captureScriptDialogOpen,
  captureSearch,
  captureSearchBody,
  captureSort,
  captureStatus,
  captureTotalCount,
  captureViewMode,
  clearCaptureFlowsAction,
  copyCaptureCurlAction,
  deleteCaptureFlowAction,
  detectLocalUpstreamsAction,
  exportCaptureHarAction,
  harImportDialogOpen,
  installCaptureCaAction,
  openEditRepeatDialog,
  pendingBreakpoints,
  refreshCaptureCaStatusAction,
  releaseAllBreakpointsAction,
  repeatFlowAction,
  selectCaptureFlowAction,
  selectedFlowDetail,
  selectedFlowId,
  shapeHostFromCapture,
  shapeProcessFromCapture,
  updateCaptureConfigAction,
  updateCaptureUiPrefs,
  upstreamDialogOpen,
  type CaptureCategory,
  type CaptureViewMode,
} from "../store/captureStore";
import { openCapturedFlowInApiLab, saveCapturedFlowToApiCollection } from "../store/apiStore";
import { driverStatus, pushToast } from "../store/miowireStore";
import { t } from "../i18n";
import {
  CaCertDialog,
  CaptureBreakpointInterceptDialog,
  CaptureBreakpointsDialog,
  CaptureScriptsDialog,
  EditRepeatDialog,
  HarImportDialog,
  UpstreamProxyDialog,
} from "../components/capture/CaptureDialogs";
import { FlowInspectorDrawer } from "../components/capture/FlowInspector";
import {
  type FlowTableRowData,
  formatBytesCompact,
  formatClock,
  methodColor,
  protocolTone,
  shortContentType,
  statusTextColor,
  statusTone,
  toggleColumnSort,
} from "../components/capture/captureFormatters";

export function CapturePage() {
  const st = () => captureStatus();
  const cfg = () => captureConfig();
  const detail = () => selectedFlowDetail();
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const manualHostExpand = signal<Record<string, boolean>>({});
  let flowTableRef: DataTableRef | null = null;

  const sortedFlows = computed<CaptureFlowSummary[]>(() => {
    const sort = captureSort();
    const dir = sort.direction === "ascending" ? 1 : -1;
    const list = [...captureFlows()];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "status":
          cmp = a.status - b.status;
          break;
        case "method":
          cmp = a.method.localeCompare(b.method);
          break;
        case "proto":
          cmp = a.protocol.localeCompare(b.protocol);
          break;
        case "url":
          cmp = `${a.host}${a.path}`.localeCompare(`${b.host}${b.path}`);
          break;
        case "type":
          cmp = shortContentType(a.contentType).localeCompare(shortContentType(b.contentType));
          break;
        case "size":
          cmp = a.reqBytes + a.respBytes - (b.reqBytes + b.respBytes);
          break;
        case "time":
          cmp = a.durationMs - b.durationMs;
          break;
        case "process":
          cmp = a.processName.localeCompare(b.processName);
          break;
        default:
          cmp = a.id - b.id;
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return b.id - a.id;
    });
    return list;
  });

  const flowColumns = computed<DataTableColumn[]>((): DataTableColumn[] => [
    { key: "status", title: t("captureColStatus"), width: 60, minWidth: 54, sortable: true, align: "center" },
    { key: "method", title: t("captureColMethod"), width: 58, minWidth: 50, sortable: true, align: "start" },
    {
      key: "url",
      title: t("captureColUrl"),
      width: 320,
      minWidth: 180,
      grow: 1,
      sortable: true,
      align: "start",
    },
    { key: "type", title: t("captureColType"), width: 64, minWidth: 50, sortable: true, align: "start" },
    { key: "size", title: t("captureColSize"), width: 64, minWidth: 52, sortable: true, align: "end" },
    {
      key: "time",
      title: t("captureColTime"),
      width: 66,
      minWidth: 58,
      sortable: true,
      align: "end",
    },
    { key: "process", title: t("captureColProcess"), width: 104, minWidth: 72, sortable: true, align: "start" },
  ]);

  const flowTableRows = computed<FlowTableRowData[]>(() =>
    sortedFlows().map((f) => ({
      id: String(f.id),
      status: f.status > 0 ? String(f.status) : "...",
      method: f.method,
      url: `${f.host}${f.path}`,
      proto: f.protocol,
      type: shortContentType(f.contentType),
      size: formatBytesCompact(f.respBytes || f.reqBytes),
      time: f.state === "active" ? "..." : `${f.durationMs}ms`,
      process: f.processName || "--",
    })),
  );

  const selectedRowIndex = computed<number | null>(() => {
    const sel = selectedFlowId();
    if (sel === null) return null;
    const idx = sortedFlows().findIndex((f) => f.id === sel);
    return idx >= 0 ? idx : null;
  });

  const treeData = computed(() => {
    const groups = new Map<
      string,
      { key: string; origin: string; host: string; flows: CaptureFlowSummary[] }
    >();
    const flowById = new Map<string, CaptureFlowSummary>();

    for (const f of sortedFlows()) {
      const origin = `${f.scheme || "http"}://${f.host || "unknown"}`;
      const key = `host:${origin}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, origin, host: f.host || "unknown", flows: [] };
        groups.set(key, g);
      }
      g.flows.push(f);
      flowById.set(`flow:${f.id}`, f);
    }

    const items: TreeItem[] = Array.from(groups.values()).map((g) => ({
      id: g.key,
      label: g.origin,
      children: g.flows.map((f) => ({
        id: `flow:${f.id}`,
        label: `${f.method} ${f.path}`,
      })),
    }));

    return { items, groups, flowById };
  });

  const expandedHosts = computed<string[]>(() => {
    const items = treeData().items;
    const overrides = manualHostExpand();
    const out: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const id = items[i]!.id;
      const ov = overrides[id];
      if (ov === true || (ov === undefined && i < 6)) {
        out.push(id);
      }
    }
    return out;
  });

  const renderTreeItem = (entry: TreeEntry) => {
    if (entry.folder) {
      const grp = treeData().groups.get(entry.id);
      const expanded = () => expandedHosts().includes(entry.id);
      return (
        <View class="flex-row items-center justify-between gap-2 w-full min-w-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Icon
              name={expanded() ? "chevronDown" : "chevronRight"}
              size={11}
              color={dark() ? "#8E8E93" : "#5C5C62"}
            />
            <Icon name="globe" size={12.5} color={accent().icon} />
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              {grp?.origin ?? entry.label}
            </Text>
          </View>
          <UiBadge label={String(grp?.flows.length ?? 0)} tone="neutral" />
        </View>
      );
    }

    const f = treeData().flowById.get(entry.id);
    if (!f) {
      return <Text class="text-[12px] truncate">{entry.label}</Text>;
    }
    return (
      <View class="flex-row items-center justify-between gap-2 w-full min-w-0 pl-4">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <Text
            class="w-[46px] text-[11px] font-bold shrink-0"
            style={{ color: methodColor(f.method, dark()) }}
          >
            {f.method}
          </Text>
          <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
            {f.path}
          </Text>
        </View>
        <View class="flex-row items-center gap-1.5 shrink-0">
          <UiBadge
            label={f.status > 0 ? String(f.status) : "..."}
            tone={statusTone(f.status, f.state)}
          />
          <Text class="w-[50px] text-right text-[11px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
            {f.state === "active" ? "..." : `${f.durationMs}ms`}
          </Text>
        </View>
      </View>
    );
  };

  const renderFlowCell = (cell: DataTableCell) => {
    const f = sortedFlows()[cell.row];
    if (!f) {
      return <Text class="text-[12px] truncate">{cell.text}</Text>;
    }

    switch (cell.key) {
      case "id":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#8E8E93]">
            {f.id}
          </Text>
        );
      case "status":
        return (
          <Text
            style={[
              TABULAR_NUMS_STYLE,
              { color: statusTextColor(f.status, f.state, dark()) },
            ]}
            class="text-[11.5px] font-bold text-center w-full"
          >
            {f.status > 0 ? String(f.status) : f.state === "error" ? "ERR" : "..."}
          </Text>
        );
      case "method":
        return (
          <Text class="text-[11.5px] font-bold truncate" style={{ color: methodColor(f.method, dark()) }}>
            {f.method}
          </Text>
        );
      case "proto":
        return (
          <View class="flex-row items-center justify-center w-full">
            <UiBadge label={f.protocol} tone={protocolTone(f.protocol)} />
          </View>
        );
      case "url":
        return (
          <Text class="text-[12px] truncate w-full">
            <Text class="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{f.host}</Text>
            <Text class="font-mono text-[#5C5C62] dark:text-[#98989D]">{f.path}</Text>
          </Text>
        );
      case "type":
        return (
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] truncate">
            {shortContentType(f.contentType)}
          </Text>
        );
      case "size":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2]">
            {formatBytesCompact(f.respBytes || f.reqBytes)}
          </Text>
        );
      case "time":
        return (
          <Text style={TABULAR_NUMS_STYLE} class="text-[11.5px] text-[#5C5C62] dark:text-[#AEAEB2]">
            {f.state === "active" ? "..." : `${f.durationMs}ms`}
          </Text>
        );
      case "process":
        return (
          <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D] truncate">
            {f.processName || "--"}
          </Text>
        );
      default:
        return <Text class="text-[12px] truncate">{cell.text}</Text>;
    }
  };

  const handleFlowContextMenu = (ev: DataTableContextMenu) => {
    if (!desktopAvailable || ev.row === null || ev.row === undefined) {
      flowTableRef?.clearMenuTarget();
      return;
    }
    const f = sortedFlows()[ev.row];
    if (!f) {
      flowTableRef?.clearMenuTarget();
      return;
    }
    const items: (MenuItem | false | null | undefined)[] = [
      {
        label: t("captureActionRepeat"),
        onSelect: () => void repeatFlowAction(f.id),
      },
      {
        label: t("captureActionEditRepeat"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) openEditRepeatDialog(d);
        },
      },
      {
        label: t("captureActionSendToApi"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) openCapturedFlowInApiLab(d);
        },
      },
      {
        label: t("captureActionSaveToApi"),
        onSelect: () => {
          selectCaptureFlowAction(f.id);
          const d = selectedFlowDetail();
          if (d && d.summary.id === f.id) saveCapturedFlowToApiCollection(d);
        },
      },
      { type: "separator" },
      {
        label: t("captureActionCopyUrl"),
        onSelect: () => {
          void Clipboard.writeText(f.url);
          pushToast({ title: t("captureActionCopyUrl"), description: f.url, tone: "info" });
        },
      },
      {
        label: t("captureActionCopyCurl"),
        onSelect: () => void copyCaptureCurlAction(f.id),
      },
      { type: "separator" },
      Boolean(f.host) && {
        label: `${t("captureActionFilterHost")} (${f.host})`,
        onSelect: () => captureHostFilter.set(f.host),
      },
      Boolean(f.processName) && {
        label: `${t("captureActionFilterProc")} (${f.processName})`,
        onSelect: () => captureProcessFilter.set(f.processName),
      },
      Boolean(f.processName) && {
        label: t("captureActionShapeProcess"),
        onSelect: () => shapeProcessFromCapture(f.processName, f.processPath),
      },
      Boolean(f.host) && {
        label: t("captureActionShapeHost"),
        onSelect: () => shapeHostFromCapture(f.host),
      },
      Boolean(f.host) && {
        label: t("captureActionBypassHost"),
        onSelect: () => addBypassHostFromCapture(f.host),
      },
      { type: "separator" },
      {
        label: "删除此条记录",
        onSelect: () => deleteCaptureFlowAction(f.id),
      },
    ];

    void Menu.popup(items, { x: ev.x, y: ev.y }).finally(() => {
      flowTableRef?.clearMenuTarget();
    });
  };

  const CATEGORY_OPTIONS: Array<{ value: CaptureCategory; label: string }> = [
    { value: "all", label: t("captureCatAll") },
    { value: "json", label: "JSON" },
    { value: "text", label: t("captureCatText") },
    { value: "media", label: t("captureCatMedia") },
    { value: "ws", label: "WS" },
    { value: "sse", label: "SSE" },
    { value: "error", label: t("captureCatError") },
  ];

  return (
    <View class="flex-1 min-h-0 px-2 pt-0.5 pb-2 flex-col gap-1.5">
      {/* Row 1: Clean Icon-Button + Tooltip DevTools Toolbar (Lifecycle moved to Sidebar Bottom Card) */}
      <View class={`px-2 py-1.5 rounded-[12px] ${cardSurfaceClass()} flex-row items-center justify-between gap-2 shrink-0`}>
        <View class="flex-1 min-w-[160px] flex-row items-center gap-1">
          <UiInput
            compact
            clearable
            code
            testID="capture-search-input"
            class="flex-1 min-w-[140px]"
            icon="search"
            value={captureSearch()}
            placeholder={t("captureSearchPlaceholder")}
            accessibilityLabel="抓包搜索过滤"
            onChange={(v) => captureSearch.set(v)}
          />
          <UiToolbarIconButton
            testID="capture-search-body-toggle"
            icon="code"
            active={captureSearchBody()}
            accessibilityLabel="同时搜索请求与响应正文"
            tooltip={captureSearchBody() ? "正文搜索已开启（点击关闭）" : "同时搜索请求与响应正文"}
            onPress={() => updateCaptureUiPrefs({ searchBody: !captureSearchBody() })}
          />
        </View>

        <View class="w-[1px] h-4 bg-black/[0.08] dark:bg-white/[0.10] shrink-0" />

        <View class="flex-row items-center gap-1 shrink-0">
          <View class="p-0.5 rounded-[8px] bg-black/[0.04] dark:bg-white/[0.06] flex-row items-center gap-0.5">
            <UiToolbarIconButton
              testID="capture-view-sequence"
              icon="list"
              active={captureViewMode() === "sequence"}
              accessibilityLabel={t("captureViewSequence")}
              tooltip="按时间序列显示"
              onPress={() => updateCaptureUiPrefs({ viewMode: "sequence" })}
            />
            <UiToolbarIconButton
              testID="capture-view-tree"
              icon="gitBranch"
              active={captureViewMode() === "tree"}
              accessibilityLabel={t("captureViewTree")}
              tooltip="按域名树分组显示"
              onPress={() => updateCaptureUiPrefs({ viewMode: "tree" })}
            />
          </View>

          <UiToolbarIconButton
            testID="capture-clear-flows"
            icon="trash"
            disabled={captureTotalCount() === 0}
            accessibilityLabel={t("captureClearBtn")}
            tooltip={t("captureClearBtn")}
            onPress={clearCaptureFlowsAction}
          />

          <View class="w-[1px] h-4 bg-black/[0.08] dark:bg-white/[0.10] mx-0.5 shrink-0" />

          <UiToolbarIconButton
            testID="capture-ca-btn"
            icon="shield"
            dotTone={st().caTrusted ? "success" : "warning"}
            accessibilityLabel="CA 证书管理"
            tooltip={st().caTrusted ? "HTTPS 根证书（已信任）" : "HTTPS 根证书（未安装，点击配置）"}
            onPress={() => {
              void refreshCaptureCaStatusAction();
              caDialogOpen.set(true);
            }}
          />
          <UiToolbarIconButton
            testID="capture-scripts-btn"
            icon="code"
            dotTone={cfg().scriptRules.some((r) => r.enabled) ? "accent" : null}
            accessibilityLabel="抓包脚本重写"
            tooltip={
              cfg().scriptRules.some((r) => r.enabled)
                ? `抓包流量重写与 Mock 脚本（已启用 ${cfg().scriptRules.filter((r) => r.enabled).length} 条）`
                : "抓包流量重写与本地 Mock 脚本"
            }
            onPress={() => captureScriptDialogOpen.set(true)}
          />
          <UiToolbarIconButton
            testID="capture-breakpoints-btn"
            icon="pause"
            dotTone={
              pendingBreakpoints().length > 0
                ? "warning"
                : cfg().breakpointsEnabled
                  ? "accent"
                  : null
            }
            accessibilityLabel="交互式断点设置"
            tooltip={
              pendingBreakpoints().length > 0
                ? `交互式断点：已有 ${pendingBreakpoints().length} 条请求/响应暂停中`
                : cfg().breakpointsEnabled
                  ? `交互式断点已开启（已启用 ${cfg().breakpointRules.filter((r) => r.enabled).length} 条规则）`
                  : "配置 Reqable 风格请求/响应交互式断点"
            }
            onPress={() => {
              if (pendingBreakpoints().length > 0) {
                breakpointInterceptOpen.set(true);
              } else {
                captureBreakpointDialogOpen.set(true);
              }
            }}
          />
          <UiToolbarIconButton
            testID="capture-upstream-btn"
            icon="sliders"
            dotTone={cfg().upstreamMode === "direct" ? null : "accent"}
            accessibilityLabel="抓包代理与上游设置"
            tooltip={
              cfg().upstreamMode === "direct"
                ? "抓包端口与二级上游代理（当前直连）"
                : `抓包代理与上游设置（${cfg().upstreamMode.toUpperCase()} :${cfg().upstreamPort}）`
            }
            onPress={() => {
              void detectLocalUpstreamsAction();
              upstreamDialogOpen.set(true);
            }}
          />
          <UiMenu
            align="end"
            trigger={
              <View
                testID="capture-har-menu"
                role="button"
                accessible
                accessibilityLabel="HAR 导入导出"
                tooltip={<UiTooltip text="导入 / 导出 HAR 1.2" placement="bottom" />}
                class="h-[28px] w-[28px] rounded-[7px] items-center justify-center bg-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-all duration-150 active:scale-[0.94] shrink-0"
              >
                <Icon name="download" size={14} color={dark() ? "#E5E5EA" : "#1D1D1F"} />
              </View>
            }
          >
            <UiMenuItem
              label={t("captureImportHarBtn")}
              icon="upload"
              onSelect={() => harImportDialogOpen.set(true)}
            />
            <UiMenuItem
              label={t("captureExportHarBtn")}
              icon="download"
              disabled={captureTotalCount() === 0}
              onSelect={() => void exportCaptureHarAction()}
            />
          </UiMenu>
        </View>
      </View>

      {/* Row 2: Single-Row Compact Category Chips + Active Filters */}
      <View class="flex-row items-center gap-1 shrink-0">
        {CATEGORY_OPTIONS.map((opt) => (
          <UiButton
            size="sm"
            variant={captureCategory() === opt.value ? "tinted" : "ghost"}
            label={opt.label}
            onPress={() => captureCategory.set(opt.value)}
          />
        ))}
        {Boolean(captureHostFilter()) && (
          <UiButton
            size="sm"
            variant="tinted"
            icon="x"
            label={`Host: ${captureHostFilter()}`}
            onPress={() => captureHostFilter.set("")}
          />
        )}
        {Boolean(captureProcessFilter()) && (
          <UiButton
            size="sm"
            variant="tinted"
            icon="x"
            label={`App: ${captureProcessFilter()}`}
            onPress={() => captureProcessFilter.set("")}
          />
        )}
      </View>

      {st().running && cfg().decryptHttps && !st().caTrusted && (
        <View class="h-[30px] px-2.5 rounded-[8px] bg-[#FF9500]/12 dark:bg-[#FF9F0A]/14 border border-[#FF9500]/28 flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Icon name="shieldAlert" size={13} color={dark() ? "#FF9F0A" : "#C96400"} />
            <Text class="text-[11.5px] font-medium text-[#8A4D00] dark:text-[#FFCF70] truncate">
              HTTPS 根证书尚未信任，浏览器 HTTPS 请求将被拦截
            </Text>
          </View>
          <View class="flex-row items-center gap-1 shrink-0">
            <UiButton
              size="xs"
              variant="primary"
              label="一键安装 CA"
              disabled={captureBusy()}
              onPress={() => void installCaptureCaAction()}
            />
            <UiButton
              size="xs"
              variant="ghost"
              label="仅透传"
              onPress={() => updateCaptureConfigAction({ decryptHttps: false })}
            />
          </View>
        </View>
      )}

      {pendingBreakpoints().length > 0 && (
        <View class="h-[30px] px-2.5 rounded-[8px] bg-[#FF9500]/14 dark:bg-[#FF9F0A]/18 border border-[#FF9500]/32 flex-row items-center justify-between gap-2 shrink-0">
          <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
            <Icon name="pause" size={13} color={dark() ? "#FF9F0A" : "#C96400"} />
            <Text class="text-[11.5px] font-medium text-[#8A4D00] dark:text-[#FFCF70] truncate">
              当前有 {pendingBreakpoints().length} 条请求/响应命中断点已暂停，等待手动处理
            </Text>
          </View>
          <View class="flex-row items-center gap-1 shrink-0">
            <UiButton
              size="xs"
              variant="primary"
              label="立即编辑放行"
              onPress={() => breakpointInterceptOpen.set(true)}
            />
            <UiButton
              size="xs"
              variant="ghost"
              label="断点规则"
              onPress={() => captureBreakpointDialogOpen.set(true)}
            />
            <UiButton
              size="xs"
              variant="ghost"
              label="全部放行"
              onPress={releaseAllBreakpointsAction}
            />
          </View>
        </View>
      )}

      {/* Row 3: Full-Width Flow Table (Never Squeezed; Detail Opens in Floating Right Drawer) */}
      <View class={`flex-1 min-w-0 min-h-0 rounded-[12px] ${cardSurfaceClass()} flex-col overflow-hidden`}>
        {sortedFlows().length === 0 ? (
          <View class="flex-1 min-h-0 flex-col">
            <View class="h-[26px] px-1 border-b border-black/[0.06] dark:border-white/[0.07] bg-black/[0.02] dark:bg-white/[0.025] flex-row items-center shrink-0">
              {flowColumns().map((col) => (
                <View
                  style={
                    col.grow
                      ? { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: col.minWidth ?? 120 }
                      : { width: col.width ?? undefined, flexShrink: 0 }
                  }
                  class={`px-1 flex-row items-center ${
                    col.align === "center"
                      ? "justify-center"
                      : col.align === "end"
                        ? "justify-end"
                        : "justify-start"
                  }`}
                >
                  <Text class="text-[11px] font-semibold text-[#515156] dark:text-[#98989D] truncate">
                    {col.title}
                  </Text>
                </View>
              ))}
            </View>
            <View class="flex-1 items-center justify-center p-6 gap-2">
              <Icon name="activity" size={20} color={dark() ? "#636366" : "#AEAEB2"} />
              <Text class="text-[12.5px] text-[#5C5C62] dark:text-[#8E8E93] text-center max-w-[420px]">
                {st().running
                  ? t("captureEmptyFlatListening", { port: st().port })
                  : t("captureEmptyFlatIdle")}
              </Text>
            </View>
          </View>
        ) : captureViewMode() === "sequence" ? (
          <AppleDataTable<FlowTableRowData>
            testID="capture-flows-table"
            ref={(r) => {
              flowTableRef = r;
            }}
            rowHeight={28}
            headerHeight={26}
            fontSize={12}
            accessibilityLabel={t("captureFlows")}
            columns={flowColumns()}
            data={flowTableRows()}
            sort={captureSort()}
            selection={selectedRowIndex() !== null ? { row: selectedRowIndex() } : null}
            classes={{
              root: "flex-1 min-h-0 border-0 rounded-none bg-transparent shadow-none",
              headerCell:
                "px-1 text-[11px] font-semibold text-[#515156] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] hover:bg-black/[0.045] dark:hover:bg-white/[0.065] transition-colors",
              cell: "px-1 text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7]",
              rowOdd: "bg-black/[0.028] dark:bg-white/[0.032]",
            }}
            onSelectionChange={({ selection }) => {
              if (selectedFlowId() === null) return;
              const row = selection?.row;
              if (row !== null && row !== undefined) {
                const f = sortedFlows()[row];
                if (f && selectedFlowId() !== f.id) selectCaptureFlowAction(f.id);
              }
            }}
            onSortChange={({ sort }) => {
              captureSort.set(sort ?? { key: "id", direction: "descending" });
            }}
            onColumnPress={({ column }) => {
              const col = flowColumns()[column];
              if (col?.sortable) captureSort.set(toggleColumnSort(captureSort(), col));
            }}
            onRowPress={({ row }) => {
              const f = sortedFlows()[row];
              if (f) selectCaptureFlowAction(f.id);
            }}
            onDoublePress={({ target }) => {
              if ("row" in target && typeof target.row === "number") {
                const f = sortedFlows()[target.row];
                if (f) selectCaptureFlowAction(f.id);
              }
            }}
            onRowActivate={({ row }) => {
              const f = sortedFlows()[row];
              if (f) selectCaptureFlowAction(f.id);
            }}
            onContextMenu={handleFlowContextMenu}
            renderCell={renderFlowCell}
          />
        ) : (
          <UiTree
            class="flex-1 min-h-0"
            items={treeData().items}
            expanded={expandedHosts()}
            onExpandedChange={({ expanded }) => {
              const expSet = new Set(expanded);
              const next: Record<string, boolean> = {};
              for (const item of treeData().items) {
                next[item.id] = expSet.has(item.id);
              }
              manualHostExpand.set(next);
            }}
            selected={selectedFlowId() !== null ? `flow:${selectedFlowId()}` : null}
            onSelectedChange={({ selected }) => {
              if (selected.startsWith("flow:")) {
                const id = Number(selected.slice(5));
                if (Number.isFinite(id)) selectCaptureFlowAction(id);
              }
            }}
            onAction={({ id }) => {
              if (id.startsWith("flow:")) {
                const fid = Number(id.slice(5));
                if (Number.isFinite(fid)) selectCaptureFlowAction(fid);
              }
            }}
            renderItem={renderTreeItem}
            accessibilityLabel={t("captureViewTree")}
          />
        )}
      </View>

      {/* Row 4: Sleek DevTools Bottom Status Bar */}
      <View class="h-[24px] px-2.5 rounded-[8px] bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-3 shrink-0">
        <View class="flex-row items-center gap-2.5 min-w-0">
          <View class="flex-row items-center gap-1.5">
            <UiStatusDot tone={st().running ? "success" : "muted"} />
            <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#E5E5EA]" style={TABULAR_NUMS_STYLE}>
              {st().running ? t("captureStatusListening", { port: st().port }) : t("captureStatusIdle")}
            </Text>
          </View>
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
            {st().systemProxyActive ? t("captureSysProxyOn") : t("captureSysProxyOff")}
          </Text>
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
            {cfg().upstreamMode === "direct"
              ? t("captureUpstreamDirectBtn")
              : `${cfg().upstreamMode.toUpperCase()} ${cfg().upstreamHost}:${cfg().upstreamPort}`}
          </Text>
        </View>
        <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]" style={TABULAR_NUMS_STYLE}>
          {t("captureStatusShowing", {
            shown: sortedFlows().length,
            total: captureTotalCount(),
          })}
        </Text>
      </View>

      <FlowInspectorDrawer
        getDetail={() => detail()}
        hasPrev={() => (selectedRowIndex() ?? 0) > 0}
        hasNext={() =>
          selectedRowIndex() !== null && selectedRowIndex()! < sortedFlows().length - 1
        }
        onPrev={() => {
          const idx = selectedRowIndex();
          if (idx !== null && idx > 0) {
            const prev = sortedFlows()[idx - 1];
            if (prev) selectCaptureFlowAction(prev.id);
          }
        }}
        onNext={() => {
          const idx = selectedRowIndex();
          if (idx !== null && idx + 1 < sortedFlows().length) {
            const next = sortedFlows()[idx + 1];
            if (next) selectCaptureFlowAction(next.id);
          }
        }}
      />
      <CaCertDialog />
      <UpstreamProxyDialog />
      <CaptureScriptsDialog />
      <CaptureBreakpointsDialog />
      <CaptureBreakpointInterceptDialog />
      <EditRepeatDialog />
      <HarImportDialog />
    </View>
  );
}
