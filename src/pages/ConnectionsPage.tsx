import { Clipboard, Text, View, computed, signal } from "nsh";
import { Menu, isAvailable as desktopAvailable, type MenuItem } from "nsh/desktop";
import {
  AppleDataTable,
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiEmpty,
  UiHelpPopover,
  UiInput,
  type DataTableCell,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTableRef,
  type DataTableSort,
  isDark,
  useAccentPalette,
} from "../ui";
import { RuleTraceDrawer } from "../components/RuleTraceDrawer";
import {
  buildVisualDraftForConnection,
  evaluateConnectionsTraceBatch,
  formatPipeSummary,
  formatSpeed,
  isLoopbackAddr,
  resolveBindingPipe,
} from "../store/ruleEngine";
import {
  addAppFromProcess,
  appTrafficList,
  apps,
  connections,
  connectionsPaused,
  createFilterRule,
  driverBusy,
  driverStatus,
  elevateAndStartDriverAction,
  engineRunning,
  globalBypass,
  installHelperTaskAction,
  inspectedConnectionId,
  openAppDetail,
  openEngineSettings,
  openRuleDetail,
  perAppSpeedSource,
  pipes,
  preferences,
  pushToast,
  rules,
  searchQuery,
  updateAppRule,
} from "../store/miowireStore";
import { t } from "../i18n";
import type {
  AppRule,
  AppTrafficSnapshot,
  LiveConnection,
  RuleEvaluationResult,
} from "../types/miowire";

const FALLBACK_TRACE_RESULT: RuleEvaluationResult = {
  blocked: false,
  effectiveLabel: "直通",
  effectiveDownCapBps: null,
  effectiveUpCapBps: null,
  effectiveLatencyMs: 0,
  effectiveLossPct: 0,
  steps: [],
};

type MonitorView = "apps" | "sockets";
type AppFilterMode = "all" | "active" | "managed" | "unmanaged";
type ConnFilter = "all" | "shaped" | "blocked" | "impaired";

const NUMERIC_SORT_KEYS = new Set(["down", "up", "conns"]);

function toggleColumnSort(cur: DataTableSort, col: DataTableColumn): DataTableSort {
  if (cur.key === col.key) {
    return {
      key: col.key,
      direction: cur.direction === "descending" ? "ascending" : "descending",
    };
  }
  return {
    key: col.key,
    direction: NUMERIC_SORT_KEYS.has(col.key) ? "descending" : "ascending",
  };
}

interface AppTableRowData {
  name: string;
  policy: string;
  down: string;
  up: string;
  conns: string;
}

interface SocketTableRowData {
  proto: string;
  app: string;
  remote: string;
  rule: string;
  down: string;
  up: string;
}

export function ConnectionsPage() {
  const monitorView = signal<MonitorView>("apps");

  // Per-App Traffic Monitor state
  const appSearch = signal("");
  const appSort = signal<DataTableSort>({ key: "down", direction: "descending" });
  const appFilter = signal<AppFilterMode>("all");
  const appSelectedRow = signal<number | null>(null);
  let appTableRef: DataTableRef | null = null;

  // Per-Socket detail state
  const filter = signal<ConnFilter>("all");
  const localQuery = signal("");
  const socketSort = signal<DataTableSort>({ key: "down", direction: "descending" });
  let socketTableRef: DataTableRef | null = null;

  const accent = () => useAccentPalette();
  const ratesUnavailable = () => perAppSpeedSource() === "needs_elevation";
  const formatRateCell = (bps: number) =>
    bps > 0 ? formatSpeed(bps) : ratesUnavailable() ? "—" : formatSpeed(0);

  const configuredAppIndex = computed(() => {
    const byPath = new Map<string, AppRule>();
    const byName = new Map<string, AppRule>();
    for (const a of apps()) {
      if (!a.isWildcard && a.exePath) {
        const lowPath = a.exePath.toLowerCase();
        if (!byPath.has(lowPath)) byPath.set(lowPath, a);
      }
      const lowName = a.name.toLowerCase();
      if (!byName.has(lowName)) byName.set(lowName, a);
    }
    return { byPath, byName };
  });

  const findConfiguredApp = (entry: AppTrafficSnapshot): AppRule | null => {
    const idx = configuredAppIndex();
    if (entry.hasFullPath) {
      const byPathHit = idx.byPath.get(entry.exePath.toLowerCase());
      if (byPathHit) return byPathHit;
    }
    return idx.byName.get(entry.name.toLowerCase()) ?? null;
  };

  const resolveAppPolicy = (
    entry: AppTrafficSnapshot,
  ): {
    configured: AppRule | null;
    label: string;
    tone: "destructive" | "primary" | "warning" | "neutral";
  } => {
    const cfg = findConfiguredApp(entry);
    if (!cfg) return { configured: null, label: t("connUnmanagedBadge"), tone: "neutral" };
    if (!cfg.enabled) return { configured: cfg, label: t("commonDisabled"), tone: "neutral" };
    const pipeList = pipes();
    const group = cfg.pipeGroupId ? pipeList.find((p) => p.id === cfg.pipeGroupId) ?? null : null;
    const resolved = resolveBindingPipe(cfg.binding, pipeList, group);
    if (!resolved.pipe) return { configured: cfg, label: t("commonUnlimited"), tone: "neutral" };
    if (resolved.pipe.action === "block") {
      return { configured: cfg, label: resolved.sourceName, tone: "destructive" };
    }
    return {
      configured: cfg,
      label: `${resolved.sourceName} · ${formatPipeSummary(resolved.pipe)}`,
      tone: "primary",
    };
  };

  const quickAddAppRule = (
    entry: AppTrafficSnapshot,
    pipeGroupId: string | null,
    openDetail: boolean,
  ) => {
    const existing = findConfiguredApp(entry);
    if (existing) {
      if (pipeGroupId !== null) {
        updateAppRule(existing.id, (prev) => ({
          ...prev,
          enabled: true,
          pipeGroupId,
          binding: { kind: "followPipeGroup" },
        }));
        const pipeName = pipes().find((p) => p.id === pipeGroupId)?.name ?? pipeGroupId;
        pushToast({ title: `已将 ${entry.name} 归入「${pipeName}」`, tone: "success" });
      }
      if (openDetail) {
        openAppDetail(existing.id, { pushBack: true });
      }
      return;
    }

    const created = addAppFromProcess(
      {
        name: entry.name,
        exePath: entry.exePath,
        pid: entry.pid,
        childCount: Math.max(0, entry.processCount - 1),
        hasFullPath: entry.hasFullPath,
      },
      pipeGroupId,
      { openDetail: false },
    );
    if (openDetail) {
      openAppDetail(created.id, { pushBack: true });
    }
  };

  const openAppSockets = (entry: AppTrafficSnapshot) => {
    localQuery.set(entry.name);
    monitorView.set("sockets");
  };

  const filteredSortedApps = computed(() => {
    const q = (appSearch() || searchQuery()).trim().toLowerCase();
    const mode = appFilter();
    const sort = appSort();
    const dir = sort.direction === "ascending" ? 1 : -1;

    const filtered = appTrafficList().filter((entry) => {
      if (q && !entry.name.toLowerCase().includes(q) && !entry.exePath.toLowerCase().includes(q)) {
        return false;
      }
      if (mode === "active") return entry.liveDownBps > 0 || entry.liveUpBps > 0;
      const cfg = findConfiguredApp(entry);
      if (mode === "managed") return cfg !== null && cfg.enabled;
      if (mode === "unmanaged") return cfg === null;
      return true;
    });

    const list = [...filtered];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "name":
          cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
          break;
        case "policy": {
          const pa = resolveAppPolicy(a).label.toLowerCase();
          const pb = resolveAppPolicy(b).label.toLowerCase();
          cmp = pa.localeCompare(pb);
          break;
        }
        case "up":
          cmp = a.liveUpBps - b.liveUpBps;
          break;
        case "conns":
          cmp = a.connectionCount - b.connectionCount;
          break;
        default:
          cmp = a.liveDownBps - b.liveDownBps;
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return (
        b.liveDownBps - a.liveDownBps ||
        b.liveUpBps - a.liveUpBps ||
        b.connectionCount - a.connectionCount ||
        a.name.localeCompare(b.name)
      );
    });
    return list;
  });

  const appTableRows = computed<AppTableRowData[]>(() =>
    filteredSortedApps().map((entry) => ({
      name: entry.name,
      policy: resolveAppPolicy(entry).label,
      down: formatRateCell(entry.liveDownBps),
      up: formatRateCell(entry.liveUpBps),
      conns: String(entry.connectionCount),
    })),
  );

  const socketTraceMap = computed(() =>
    monitorView() === "sockets"
      ? evaluateConnectionsTraceBatch(
          connections(),
          apps(),
          pipes(),
          rules(),
          preferences(),
          engineRunning(),
          globalBypass(),
        )
      : new Map<string, RuleEvaluationResult>(),
  );

  const socketHostText = (conn: LiveConnection): string =>
    conn.remoteDomain
      ? `${conn.remoteDomain} (${conn.remoteAddr}:${conn.remotePort})`
      : `${conn.remoteAddr}:${conn.remotePort}`;

  const filteredSortedConnections = computed(() => {
    const q = (localQuery() || searchQuery()).trim().toLowerCase();
    const traceMap = socketTraceMap();
    const mode = filter();
    const sort = socketSort();
    const dir = sort.direction === "ascending" ? 1 : -1;

    const filtered = connections().filter((conn) => {
      if (q) {
        const hitText =
          conn.appName.toLowerCase().includes(q) ||
          conn.remoteAddr.toLowerCase().includes(q) ||
          (conn.remoteDomain?.toLowerCase().includes(q) ?? false) ||
          String(conn.remotePort).includes(q);
        if (!hitText) return false;
      }

      if (mode === "all") return true;
      const evalRes = traceMap.get(conn.id) ?? FALLBACK_TRACE_RESULT;
      if (mode === "blocked") return evalRes.blocked;
      if (mode === "impaired") return evalRes.effectiveLatencyMs > 0 || evalRes.effectiveLossPct > 0;
      if (mode === "shaped") {
        return (
          evalRes.blocked ||
          evalRes.effectiveDownCapBps !== null ||
          evalRes.effectiveUpCapBps !== null ||
          evalRes.effectiveLatencyMs > 0 ||
          evalRes.effectiveLossPct > 0
        );
      }
      return true;
    });

    const list = [...filtered];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "proto":
          cmp = a.protocol.localeCompare(b.protocol);
          break;
        case "app":
          cmp = a.appName.toLowerCase().localeCompare(b.appName.toLowerCase());
          break;
        case "remote":
          cmp = socketHostText(a).toLowerCase().localeCompare(socketHostText(b).toLowerCase());
          break;
        case "rule": {
          const ra = (traceMap.get(a.id) ?? FALLBACK_TRACE_RESULT).effectiveLabel;
          const rb = (traceMap.get(b.id) ?? FALLBACK_TRACE_RESULT).effectiveLabel;
          cmp = ra.localeCompare(rb);
          break;
        }
        case "up":
          cmp = a.liveUpBps - b.liveUpBps;
          break;
        default:
          cmp = a.liveDownBps - b.liveDownBps;
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return (
        b.liveDownBps - a.liveDownBps ||
        b.liveUpBps - a.liveUpBps ||
        a.appName.localeCompare(b.appName)
      );
    });
    return list;
  });

  const socketTableRows = computed<SocketTableRowData[]>(() => {
    const traceMap = socketTraceMap();
    return filteredSortedConnections().map((conn) => ({
      proto: conn.protocol.toUpperCase(),
      app: conn.appName,
      remote: socketHostText(conn),
      rule: (traceMap.get(conn.id) ?? FALLBACK_TRACE_RESULT).effectiveLabel,
      down: formatRateCell(conn.liveDownBps),
      up: formatRateCell(conn.liveUpBps),
    }));
  });

  const appColumns = computed<DataTableColumn[]>((): DataTableColumn[] => [
    {
      key: "name",
      title: t("connColApp"),
      width: 204,
      minWidth: 140,
      grow: 1.4,
      sortable: true,
      align: "start",
    },
    {
      key: "policy",
      title: t("connColPolicy"),
      width: 158,
      minWidth: 108,
      grow: 1.0,
      sortable: true,
      align: "start",
    },
    {
      key: "down",
      title: t("connColDown"),
      width: 112,
      minWidth: 92,
      sortable: true,
      align: "end",
    },
    {
      key: "up",
      title: t("connColUp"),
      width: 112,
      minWidth: 92,
      sortable: true,
      align: "end",
    },
    {
      key: "conns",
      title: t("connColSockets"),
      width: 94,
      minWidth: 84,
      sortable: true,
      align: "end",
    },
  ]);

  const socketColumns = computed<DataTableColumn[]>((): DataTableColumn[] => [
    {
      key: "proto",
      title: t("connColProto"),
      width: 82,
      minWidth: 74,
      sortable: true,
      align: "center",
    },
    {
      key: "app",
      title: t("connColApp"),
      width: 168,
      minWidth: 120,
      grow: 0.9,
      sortable: true,
      align: "start",
    },
    {
      key: "remote",
      title: t("connColRemote"),
      width: 230,
      minWidth: 150,
      grow: 1.8,
      sortable: true,
      align: "start",
    },
    {
      key: "rule",
      title: t("connColRule"),
      width: 132,
      minWidth: 96,
      grow: 0.7,
      sortable: true,
      align: "start",
    },
    {
      key: "down",
      title: t("connColDown"),
      width: 102,
      minWidth: 86,
      sortable: true,
      align: "end",
    },
    {
      key: "up",
      title: t("connColUp"),
      width: 102,
      minWidth: 86,
      sortable: true,
      align: "end",
    },
  ]);

  const renderAppCell = (cell: DataTableCell) => {
    const entry = filteredSortedApps()[cell.row];
    if (!entry) {
      return (
        <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
          {cell.text}
        </Text>
      );
    }

    switch (cell.key) {
      case "name":
        return (
          <View class="flex-row items-center gap-2 min-w-0 w-full">
            <View
              class="w-6 h-6 rounded-[6px] items-center justify-center shrink-0"
              style={{ backgroundColor: accent().softBg }}
            >
              <Icon name="appWindow" size={12.5} color={accent().icon} />
            </View>
            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
              {entry.name}
            </Text>
            {entry.processCount > 1 && (
              <UiBadge
                label={t("connProcInstances", { count: entry.processCount })}
                tone="neutral"
              />
            )}
          </View>
        );
      case "policy": {
        const policy = resolveAppPolicy(entry);
        return (
          <View class="flex-row items-center min-w-0 w-full">
            <UiBadge label={policy.label} tone={policy.tone} class="max-w-full" />
          </View>
        );
      }
      case "down":
        return (
          <Text
            style={TABULAR_NUMS_STYLE}
            class={`text-[12px] font-semibold truncate ${
              entry.liveDownBps > 0
                ? "text-[#248A3D] dark:text-[#30D158]"
                : "text-[#8E8E93] dark:text-[#8E8E93] font-normal"
            }`}
          >
            {formatRateCell(entry.liveDownBps)}
          </Text>
        );
      case "up":
        return (
          <Text
            style={TABULAR_NUMS_STYLE}
            class={`text-[12px] font-semibold truncate ${
              entry.liveUpBps > 0
                ? "text-[#D97706] dark:text-[#FF9F0A]"
                : "text-[#8E8E93] dark:text-[#8E8E93] font-normal"
            }`}
          >
            {formatRateCell(entry.liveUpBps)}
          </Text>
        );
      case "conns":
        return (
          <Text
            style={TABULAR_NUMS_STYLE}
            class="text-[12px] font-medium text-[#515156] dark:text-[#AEAEB2]"
          >
            {entry.connectionCount}
          </Text>
        );
      default:
        return (
          <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
            {cell.text}
          </Text>
        );
    }
  };

  const renderSocketCell = (cell: DataTableCell) => {
    const conn = filteredSortedConnections()[cell.row];
    if (!conn) {
      return (
        <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
          {cell.text}
        </Text>
      );
    }

    const evalRes = socketTraceMap().get(conn.id) ?? FALLBACK_TRACE_RESULT;
    const badgeTone = (): "destructive" | "primary" | "warning" | "neutral" => {
      if (evalRes.blocked) return "destructive";
      if (evalRes.effectiveLabel.startsWith("豁免")) return "warning";
      if (
        evalRes.effectiveLabel !== "直通" &&
        evalRes.effectiveLabel !== "全局直通" &&
        evalRes.effectiveLabel !== "已暂停" &&
        evalRes.effectiveLabel !== "未启动"
      ) {
        return "primary";
      }
      return "neutral";
    };

    switch (cell.key) {
      case "proto":
        return (
          <View class="flex-row items-center justify-center w-full">
            <View class="px-1.5 py-0.5 rounded-[5px] bg-black/[0.06] dark:bg-white/[0.10] shrink-0">
              <Text class="text-[10px] font-bold uppercase text-[#3A3A3C] dark:text-[#D1D1D6]">
                {conn.protocol}
              </Text>
            </View>
          </View>
        );
      case "app":
        return (
          <View class="flex-row items-center gap-1.5 min-w-0 w-full pr-1">
            <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
              {conn.appName}
            </Text>
            <Text
              style={TABULAR_NUMS_STYLE}
              class="text-[10.5px] text-[#8E8E93] dark:text-[#8E8E93] shrink-0"
            >
              {conn.pid}
            </Text>
          </View>
        );
      case "remote":
        return (
          <View class="flex-row items-center gap-1.5 min-w-0 w-full">
            <Text
              style={TABULAR_NUMS_STYLE}
              class="text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0"
            >
              {socketHostText(conn)}
            </Text>
            {isLoopbackAddr(conn.remoteAddr) ? (
              <UiBadge label="LOCAL" tone="neutral" />
            ) : (
              conn.isLan && <UiBadge label="LAN" tone="neutral" />
            )}
          </View>
        );
      case "rule":
        return (
          <View class="flex-row items-center min-w-0 w-full">
            <UiBadge label={evalRes.effectiveLabel} tone={badgeTone()} class="max-w-full" />
          </View>
        );
      case "down":
        return (
          <Text
            style={TABULAR_NUMS_STYLE}
            class={`text-[12px] font-semibold truncate ${
              conn.liveDownBps > 0
                ? "text-[#248A3D] dark:text-[#30D158]"
                : "text-[#8E8E93] dark:text-[#8E8E93] font-normal"
            }`}
          >
            {formatRateCell(conn.liveDownBps)}
          </Text>
        );
      case "up":
        return (
          <Text
            style={TABULAR_NUMS_STYLE}
            class={`text-[12px] font-semibold truncate ${
              conn.liveUpBps > 0
                ? "text-[#D97706] dark:text-[#FF9F0A]"
                : "text-[#8E8E93] dark:text-[#8E8E93] font-normal"
            }`}
          >
            {formatRateCell(conn.liveUpBps)}
          </Text>
        );
      default:
        return (
          <Text class="text-[12.5px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
            {cell.text}
          </Text>
        );
    }
  };

  const handleAppContextMenu = (ev: DataTableContextMenu) => {
    if (!desktopAvailable || ev.row === null || ev.row === undefined) {
      appTableRef?.clearMenuTarget();
      return;
    }
    const entry = filteredSortedApps()[ev.row];
    if (!entry) {
      appTableRef?.clearMenuTarget();
      return;
    }
    const cfg = findConfiguredApp(entry);
    const items: (MenuItem | false | null | undefined)[] = [
      cfg
        ? {
            label: t("connCtxOpenAppRule"),
            onSelect: () => openAppDetail(cfg.id, { pushBack: true }),
          }
        : {
            label: t("connCtxQuickAddApp"),
            onSelect: () => quickAddAppRule(entry, null, false),
          },
      !cfg && {
        label: t("connCtxAddAndEditApp"),
        onSelect: () => quickAddAppRule(entry, null, true),
      },
      {
        label: t("connCtxBindPipe"),
        submenu: pipes().map((p) => ({
          label: p.name,
          onSelect: () => quickAddAppRule(entry, p.id, false),
        })),
      },
      {
        label: t("connCtxViewSockets"),
        onSelect: () => openAppSockets(entry),
      },
      { type: "separator" },
      {
        label: t("connCtxCopyPath"),
        onSelect: () => {
          void Clipboard.writeText(entry.exePath);
          pushToast({ title: entry.exePath, tone: "info" });
        },
      },
      {
        label: t("connCtxBlockApp"),
        destructive: true,
        onSelect: () => quickAddAppRule(entry, "pipe-block-all", false),
      },
    ];

    void Menu.popup(items, { x: ev.x, y: ev.y }).finally(() => {
      appTableRef?.clearMenuTarget();
    });
  };

  const handleSocketContextMenu = (ev: DataTableContextMenu) => {
    if (!desktopAvailable || ev.row === null || ev.row === undefined) {
      socketTableRef?.clearMenuTarget();
      return;
    }
    const conn = filteredSortedConnections()[ev.row];
    if (!conn) {
      socketTableRef?.clearMenuTarget();
      return;
    }
    const items: (MenuItem | false | null | undefined)[] = [
      {
        label: "查看命中链诊断…",
        onSelect: () => inspectedConnectionId.set(conn.id),
      },
      {
        label: `配置 ${conn.appName} 管道…`,
        onSelect: () => {
          const existing = apps().find((a) => a.name.toLowerCase() === conn.appName.toLowerCase());
          if (existing) {
            openAppDetail(existing.id, { pushBack: true });
          } else {
            const created = addAppFromProcess(
              { name: conn.appName, exePath: conn.exePath, pid: conn.pid, childCount: 0 },
              null,
            );
            openAppDetail(created.id, { pushBack: true });
          }
        },
      },
      { type: "separator" },
      {
        label: `对目标 IP (${conn.remoteAddr}) 建规则…`,
        onSelect: () => {
          const created = createFilterRule({
            name: `${conn.appName} → ${conn.remoteAddr}`,
            draft: buildVisualDraftForConnection({
              appName: conn.appName,
              remoteAddr: conn.remoteAddr,
              remotePort: conn.remotePort,
              protocol: conn.protocol,
            }),
          });
          openRuleDetail(created.id, { pushBack: true });
        },
      },
      Boolean(conn.remoteDomain) && {
        label: `对域名 (${conn.remoteDomain}) 建规则…`,
        onSelect: () => {
          const created = createFilterRule({
            name: `域名 ${conn.remoteDomain}`,
            draft: buildVisualDraftForConnection({
              remoteDomain: conn.remoteDomain ?? "",
            }),
          });
          openRuleDetail(created.id, { pushBack: true });
        },
      },
      {
        label: t("connCtxBindPipe"),
        submenu: pipes().map((p) => ({
          label: p.name,
          onSelect: () => {
            const existing = apps().find((a) => a.name.toLowerCase() === conn.appName.toLowerCase());
            if (existing) {
              updateAppRule(existing.id, (prev) => ({
                ...prev,
                enabled: true,
                pipeGroupId: p.id,
                binding: { kind: "followPipeGroup" },
              }));
              pushToast({ title: `已将 ${conn.appName} 归入「${p.name}」`, tone: "success" });
            } else {
              addAppFromProcess(
                { name: conn.appName, exePath: conn.exePath, pid: conn.pid, childCount: 0 },
                p.id,
              );
            }
          },
        })),
      },
      { type: "separator" },
      {
        label: `复制 ${conn.remoteAddr}:${conn.remotePort}`,
        onSelect: () => {
          void Clipboard.writeText(`${conn.remoteAddr}:${conn.remotePort}`);
          pushToast({ title: "已复制目标地址到剪贴板", tone: "info" });
        },
      },
      {
        label: `立即拦截 ${conn.appName}`,
        destructive: true,
        onSelect: () => {
          const created = addAppFromProcess(
            { name: conn.appName, exePath: conn.exePath, pid: conn.pid, childCount: 0 },
            "pipe-block-all",
          );
          updateAppRule(created.id, (prev) => ({
            ...prev,
            enabled: true,
            pipeGroupId: "pipe-block-all",
            binding: { kind: "followPipeGroup" },
          }));
          pushToast({ title: `已拦截 ${conn.appName}`, tone: "destructive" });
        },
      },
    ];

    void Menu.popup(items, { x: ev.x, y: ev.y }).finally(() => {
      socketTableRef?.clearMenuTarget();
    });
  };

  const inspectedRow = computed<number | null>(() => {
    const id = inspectedConnectionId();
    if (!id) return null;
    const idx = filteredSortedConnections().findIndex((c) => c.id === id);
    return idx >= 0 ? idx : null;
  });

  return (
    <View class="relative flex-1 flex-col min-h-0 min-w-0 p-3.5 gap-2.5">
      {/* Row 1: Monitor View Switcher + Pause / Count */}
      <View class="flex-row items-center justify-between gap-2.5 shrink-0 flex-wrap">
        <AppleSegmented<MonitorView>
          size="sm"
          class="w-[228px]"
          accessibilityLabel="监控视图切换"
          value={monitorView()}
          options={[
            { value: "apps", label: t("connViewByApp") },
            { value: "sockets", label: t("connViewSockets") },
          ]}
          onChange={(v) => monitorView.set(v)}
        />

        <View class="flex-row items-center gap-2 shrink-0">
          <UiButton
            size="sm"
            variant={connectionsPaused() ? "primary" : "secondary"}
            icon={connectionsPaused() ? "play" : "pause"}
            label={connectionsPaused() ? t("connResumeBtn") : t("connPauseBtn")}
            onPress={() => connectionsPaused.update((v) => !v)}
          />
          <View class="px-2.5 h-[30px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] items-center justify-center">
            <Text
              class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
              style={TABULAR_NUMS_STYLE}
            >
              {monitorView() === "apps" ? filteredSortedApps().length : filteredSortedConnections().length}
            </Text>
          </View>
        </View>
      </View>

      {ratesUnavailable() && (
        <View
          testID="conn-elevation-banner"
          class="rounded-[12px] px-3.5 py-2 bg-[#FF9500]/10 dark:bg-[#FF9F0A]/14 border border-[#FF9500]/28 flex-row items-center justify-between gap-2.5 flex-wrap shrink-0"
        >
          <View class="flex-row items-center gap-2 flex-1 min-w-[220px]">
            <Icon name="shieldAlert" size={15} color={isDark() ? "#FF9F0A" : "#C96400"} />
            <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
              {t("connElevationBannerTitle")}
            </Text>
            <UiHelpPopover
              content={t("connEtwHint")}
              align="end"
              accessibilityLabel="实时测速说明"
            />
          </View>
          <View class="flex-row items-center gap-1.5 shrink-0">
            {!driverStatus().isElevated && !driverStatus().helperRegistered ? (
              <>
                <UiButton
                  size="sm"
                  variant="primary"
                  icon="shield"
                  disabled={driverBusy()}
                  label={t("authPermanentBtn")}
                  onPress={() => {
                    void installHelperTaskAction();
                  }}
                />
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon="zap"
                  disabled={driverBusy()}
                  label={t("authOnceBtn")}
                  onPress={() => {
                    void elevateAndStartDriverAction();
                  }}
                />
              </>
            ) : (
              <>
                <UiButton
                  size="sm"
                  variant="primary"
                  icon="play"
                  disabled={driverBusy()}
                  label={t("authStartNowBtn")}
                  onPress={() => {
                    void elevateAndStartDriverAction();
                  }}
                />
                <UiButton
                  size="sm"
                  variant="secondary"
                  label={t("authSettingsBtn")}
                  onPress={openEngineSettings}
                />
              </>
            )}
          </View>
        </View>
      )}

      {monitorView() === "apps" ? (
        <View class="flex-1 flex-col min-h-0 min-w-0 gap-2.5">
          {/* Row 2: Search + Filter */}
          <View class="flex-row items-center justify-between gap-2 shrink-0 flex-wrap">
            <UiInput
              value={appSearch()}
              onChange={(v) => appSearch.set(v)}
              placeholder={t("connAppSearchPlaceholder")}
              icon="search"
              class="flex-1 min-w-[160px]"
            />

            <AppleSegmented<AppFilterMode>
              size="sm"
              class="w-[244px]"
              value={appFilter()}
              options={[
                { value: "all", label: t("connAppFilterAll") },
                { value: "active", label: t("connAppFilterActive") },
                { value: "managed", label: t("connAppFilterManaged") },
                { value: "unmanaged", label: t("connAppFilterUnmanaged") },
              ]}
              onChange={(v) => appFilter.set(v)}
            />
          </View>

          <AppleDataTable<AppTableRowData>
            testID="app-traffic-table"
            ref={(r) => {
              appTableRef = r;
            }}
            accessibilityLabel={t("connViewByApp")}
            columns={appColumns()}
            data={appTableRows()}
            sort={appSort()}
            selection={appSelectedRow() !== null ? { row: appSelectedRow() } : null}
            onSelectionChange={({ selection }) => {
              appSelectedRow.set(selection?.row ?? null);
            }}
            onSortChange={({ sort }) => {
              appSort.set(sort ?? { key: "down", direction: "descending" });
            }}
            onColumnPress={({ column }) => {
              const col = appColumns()[column];
              if (col?.sortable) appSort.set(toggleColumnSort(appSort(), col));
            }}
            onDoublePress={({ target }) => {
              if (target.row !== null && target.row !== undefined) {
                const entry = filteredSortedApps()[target.row];
                if (entry) openAppSockets(entry);
              }
            }}
            onRowActivate={({ row }) => {
              const entry = filteredSortedApps()[row];
              if (entry) openAppSockets(entry);
            }}
            onContextMenu={handleAppContextMenu}
            renderCell={renderAppCell}
            empty={
              <UiEmpty
                icon="appWindow"
                title={t("connAppEmptyTitle")}
                description={t("connAppEmptyDesc")}
              />
            }
          />
        </View>
      ) : (
        <View class="flex-1 flex-col min-h-0 min-w-0 gap-2.5">
          {/* Per-Socket Filter Bar */}
          <View class="flex-row items-center justify-between gap-2 shrink-0 flex-wrap">
            <UiInput
              value={localQuery()}
              onChange={(v) => localQuery.set(v)}
              placeholder={t("connSearchPlaceholder")}
              icon="search"
              class="flex-1 min-w-[160px]"
            />

            <AppleSegmented<ConnFilter>
              size="sm"
              class="w-[228px]"
              value={filter()}
              options={[
                { value: "all", label: t("connFilterAll") },
                { value: "shaped", label: t("connFilterShaped") },
                { value: "impaired", label: t("connFilterImpaired") },
                { value: "blocked", label: t("connFilterBlocked") },
              ]}
              onChange={(v) => filter.set(v)}
            />
          </View>

          <AppleDataTable<SocketTableRowData>
            testID="connections-table"
            ref={(r) => {
              socketTableRef = r;
            }}
            accessibilityLabel={t("connViewSockets")}
            columns={socketColumns()}
            data={socketTableRows()}
            sort={socketSort()}
            selection={inspectedRow() !== null ? { row: inspectedRow() } : null}
            onSortChange={({ sort }) => {
              socketSort.set(sort ?? { key: "down", direction: "descending" });
            }}
            onColumnPress={({ column }) => {
              const col = socketColumns()[column];
              if (col?.sortable) socketSort.set(toggleColumnSort(socketSort(), col));
            }}
            onRowPress={({ row }) => {
              const conn = filteredSortedConnections()[row];
              if (conn) inspectedConnectionId.set(conn.id);
            }}
            onRowActivate={({ row }) => {
              const conn = filteredSortedConnections()[row];
              if (conn) inspectedConnectionId.set(conn.id);
            }}
            onContextMenu={handleSocketContextMenu}
            renderCell={renderSocketCell}
            empty={
              <UiEmpty
                icon="activity"
                title={t("connEmptyTitle")}
                description={t("connEmptyDesc")}
              />
            }
          />
        </View>
      )}

      <RuleTraceDrawer />
    </View>
  );
}
