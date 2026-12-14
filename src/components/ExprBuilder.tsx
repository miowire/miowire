import { Scroll, Text, View, effect, signal } from "nsh";
import {
  AppleSegmented,
  CircularIconButton,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiDialog,
  UiInput,
  UiSelect,
  isDark,
} from "../ui";
import {
  VISUAL_FIELD_DEFS,
  VISUAL_OPERATOR_LABELS,
  buildExpressionFromVisual,
  createVisualCondition,
  createVisualSubGroup,
  evaluateRuleAgainstConnections,
  formatExpression,
  getVisualFieldDef,
  nextVisualUid,
  validateExpression,
} from "../store/ruleEngine";
import {
  connections,
  pickExecutablePath,
  processesLoading,
  pushToast,
  refreshRunningProcesses,
  runningProcesses,
} from "../store/miowireStore";
import type {
  LiveConnection,
  VisualCombinator,
  VisualConditionRow,
  VisualConditionSubGroup,
  VisualFieldId,
  VisualFilterDraft,
  VisualOperator,
} from "../types/miowire";

const FIELD_SELECT_ITEMS = VISUAL_FIELD_DEFS.map((f) => ({
  value: f.id,
  title: f.label,
}));

const EXPR_SNIPPETS = [
  { label: "进程 app ==", snippet: 'app == "chrome.exe"' },
  { label: "进程树 proc.tree", snippet: 'any(proc.tree[*] == "pwsh.exe")' },
  { label: "目录前缀 starts_with", snippet: 'starts_with(proc.path, r#"C:\\Program Files"#)' },
  { label: "端口集合 dst.port in", snippet: "dst.port in {80 443 8000..9000}" },
  { label: "源端口 src.port >", snippet: "src.port > 1024" },
  { label: "排除内网 $lan", snippet: "not dst.ip in $lan" },
  { label: "网段 dst.ip in", snippet: "dst.ip in {104.16.0.0/12}" },
  { label: "域名通配 wildcard", snippet: 'dst.domain wildcard "*.cloudflare.com"' },
  { label: "域名正则 matches", snippet: 'dst.domain matches "^cdn\\."' },
  { label: "大包 pkt.len >", snippet: "pkt.len > 1000" },
];

interface SceneTemplate {
  id: string;
  label: string;
  build: () => VisualFilterDraft;
}

const SCENE_TEMPLATES: SceneTemplate[] = [
  {
    id: "proc-port",
    label: "进程 + 端口",
    build: () => ({
      combinator: "and",
      conditions: [createVisualCondition("app", { op: "eq", value: "chrome.exe" })],
      groups: [
        createVisualSubGroup("or", [
          createVisualCondition("dst.port", { op: "eq", value: "80" }),
          createVisualCondition("dst.port", { op: "eq", value: "443" }),
        ]),
      ],
    }),
  },
  {
    id: "wan-outbound",
    label: "排除内网出站",
    build: () => ({
      combinator: "and",
      conditions: [
        createVisualCondition("dir", { op: "eq", value: "outbound" }),
        createVisualCondition("dst.ip", { op: "not_in", value: "$lan" }),
      ],
      groups: [],
    }),
  },
  {
    id: "dir-path",
    label: "目录内程序",
    build: () => ({
      combinator: "and",
      conditions: [
        createVisualCondition("proc.path", {
          op: "starts_with",
          value: "C:\\Program Files",
        }),
      ],
      groups: [],
    }),
  },
  {
    id: "cidr-net",
    label: "指定网段 CIDR",
    build: () => ({
      combinator: "and",
      conditions: [
        createVisualCondition("dst.ip", { op: "in", value: "104.16.0.0/12" }),
        createVisualCondition("proto", { op: "eq", value: "tcp" }),
      ],
      groups: [],
    }),
  },
  {
    id: "udp-game",
    label: "UDP 游戏端口",
    build: () => ({
      combinator: "and",
      conditions: [
        createVisualCondition("proto", { op: "eq", value: "udp" }),
        createVisualCondition("dst.port", { op: "in", value: "27000..27100 3478" }),
      ],
      groups: [],
    }),
  },
  {
    id: "large-pkt",
    label: "大包弱网 >1000B",
    build: () => ({
      combinator: "and",
      conditions: [
        createVisualCondition("tcp.flags.ack", { op: "is_true", value: "" }),
        createVisualCondition("pkt.len", { op: "gt", value: "1000" }),
      ],
      groups: [],
    }),
  },
];

const SYNTAX_GUIDE_ITEMS = [
  {
    title: "进程与路径",
    desc: 'app == "chrome.exe" · any(proc.tree[*] == "pwsh.exe") · starts_with(proc.path, r#"C:\\Tools"#)',
  },
  {
    title: "集合与范围",
    desc: 'dst.port in {80 443 8000..9000} · not dst.port in {22} · app in {"chrome.exe" "msedge.exe"}',
  },
  {
    title: "IP 与列表预设",
    desc: "dst.ip in {104.16.0.0/12 1.1.1.1} · not dst.ip in $lan · dst.ip in $public · cidr(dst.ip, 24, 64)",
  },
  {
    title: "函数与通配",
    desc: 'dst.domain wildcard "*.cloudflare.com" · dst.domain matches "^cdn\\." · lower(app) · len(dst.domain)',
  },
  {
    title: "Wireshark 别名",
    desc: "兼容 ip.dst · ip.src · tcp.dstport · udp.srcport · http.host · frame.len · tcp.flags.syn/ack/reset",
  },
  {
    title: "逻辑优先级",
    desc: "支持 () 分组、not / ! 取反、and / && 与、xor / ^^ 异或、or / || 或，路径可用 r#\"C:\\...\"# 原始串",
  },
];

interface VisualStructure {
  condIds: string[];
  groups: Array<{ id: string; condIds: string[] }>;
}

function computeVisualStructure(draft: VisualFilterDraft): VisualStructure {
  return {
    condIds: draft.conditions.map((c) => c.id),
    groups: draft.groups.map((g) => ({
      id: g.id,
      condIds: g.conditions.map((c) => c.id),
    })),
  };
}

function visualStructureKey(s: VisualStructure): string {
  return `${s.condIds.join(",")}|${s.groups
    .map((g) => `${g.id}:${g.condIds.join(",")}`)
    .join(";")}`;
}

export function ExprBuilder(props: {
  mode: "visual" | "expression";
  visualDraft: VisualFilterDraft;
  expression: string;
  onChangeMode: (mode: "visual" | "expression") => void;
  onChangeVisual: (draft: VisualFilterDraft, generatedExpr: string) => void;
  onChangeExpression: (expr: string) => void;
}) {
  const dark = () => isDark();
  const showSyntaxRef = signal(false);
  const showMatchedPreview = signal(false);
  const pickerTarget = signal<{ groupId: string | null; rowId: string; field: VisualFieldId } | null>(null);
  const procSearch = signal("");

  // Deduplicate structural switches so typing never remounts inputs or drops focus
  const activeMode = signal<"visual" | "expression">(props.mode);
  effect(() => {
    const m = props.mode;
    if (m !== activeMode()) {
      activeMode.set(m);
    }
  });

  const visualStructure = signal<VisualStructure>(computeVisualStructure(props.visualDraft));
  let lastStructKey = visualStructureKey(visualStructure());
  effect(() => {
    const next = computeVisualStructure(props.visualDraft);
    const nextKey = visualStructureKey(next);
    if (nextKey !== lastStructKey) {
      lastStructKey = nextKey;
      visualStructure.set(next);
    }
  });

  const generatedPreview = () => buildExpressionFromVisual(props.visualDraft);
  const activeExpr = () =>
    (props.mode === "visual" ? generatedPreview() : props.expression).trim();
  const validation = () => validateExpression(activeExpr());

  const liveMatches = (): { hit: number; total: number; samples: LiveConnection[] } => {
    const conns = connections();
    if (conns.length === 0 || !validation().valid) {
      return { hit: 0, total: conns.length, samples: [] };
    }
    const results = evaluateRuleAgainstConnections(activeExpr(), conns);
    const matched: LiveConnection[] = [];
    for (let i = 0; i < conns.length; i += 1) {
      if (results[i]) matched.push(conns[i]!);
    }
    return { hit: matched.length, total: conns.length, samples: matched.slice(0, 6) };
  };

  const totalRowCount = () =>
    props.visualDraft.conditions.length +
    props.visualDraft.groups.reduce((acc, g) => acc + g.conditions.length, 0);

  const commitDraft = (next: VisualFilterDraft) => {
    props.onChangeVisual(next, buildExpressionFromVisual(next));
  };

  const updateConditionInList = (
    list: VisualConditionRow[],
    rowId: string,
    updater: (row: VisualConditionRow) => VisualConditionRow,
  ) => list.map((r) => (r.id === rowId ? updater(r) : r));

  const patchRow = (
    groupId: string | null,
    rowId: string,
    updater: (row: VisualConditionRow) => VisualConditionRow,
  ) => {
    if (groupId === null) {
      commitDraft({
        ...props.visualDraft,
        conditions: updateConditionInList(props.visualDraft.conditions, rowId, updater),
      });
    } else {
      commitDraft({
        ...props.visualDraft,
        groups: props.visualDraft.groups.map((g) =>
          g.id === groupId
            ? { ...g, conditions: updateConditionInList(g.conditions, rowId, updater) }
            : g,
        ),
      });
    }
  };

  const addRootCondition = (field: VisualFieldId = "dst.port") => {
    commitDraft({
      ...props.visualDraft,
      conditions: [...props.visualDraft.conditions, createVisualCondition(field)],
    });
  };

  const duplicateRow = (groupId: string | null, rowId: string) => {
    const cloneList = (list: VisualConditionRow[]) => {
      const idx = list.findIndex((r) => r.id === rowId);
      if (idx < 0) return list;
      const src = list[idx]!;
      const copy: VisualConditionRow = { ...src, id: nextVisualUid("row") };
      return [...list.slice(0, idx + 1), copy, ...list.slice(idx + 1)];
    };

    if (groupId === null) {
      commitDraft({
        ...props.visualDraft,
        conditions: cloneList(props.visualDraft.conditions),
      });
    } else {
      commitDraft({
        ...props.visualDraft,
        groups: props.visualDraft.groups.map((g) =>
          g.id === groupId ? { ...g, conditions: cloneList(g.conditions) } : g,
        ),
      });
    }
  };

  const removeRow = (groupId: string | null, rowId: string) => {
    if (totalRowCount() <= 1) return;
    if (groupId === null) {
      commitDraft({
        ...props.visualDraft,
        conditions: props.visualDraft.conditions.filter((r) => r.id !== rowId),
      });
    } else {
      commitDraft({
        ...props.visualDraft,
        groups: props.visualDraft.groups
          .map((g) =>
            g.id === groupId
              ? { ...g, conditions: g.conditions.filter((r) => r.id !== rowId) }
              : g,
          )
          .filter((g) => g.conditions.length > 0),
      });
    }
  };

  const addSubGroup = () => {
    const fallbackComb: VisualCombinator = props.visualDraft.combinator === "and" ? "or" : "and";
    commitDraft({
      ...props.visualDraft,
      groups: [
        ...props.visualDraft.groups,
        createVisualSubGroup(fallbackComb, [createVisualCondition("dst.port")]),
      ],
    });
  };

  const updateSubGroup = (
    groupId: string,
    updater: (grp: VisualConditionSubGroup) => VisualConditionSubGroup,
  ) => {
    commitDraft({
      ...props.visualDraft,
      groups: props.visualDraft.groups.map((g) => (g.id === groupId ? updater(g) : g)),
    });
  };

  const removeSubGroup = (groupId: string) => {
    if (props.visualDraft.conditions.length === 0 && props.visualDraft.groups.length <= 1) return;
    commitDraft({
      ...props.visualDraft,
      groups: props.visualDraft.groups.filter((g) => g.id !== groupId),
    });
  };

  const switchMode = (nextMode: "visual" | "expression") => {
    if (nextMode === props.mode) return;
    if (nextMode === "expression") {
      props.onChangeExpression(generatedPreview());
      props.onChangeMode("expression");
      return;
    }

    const res = validateExpression(props.expression);
    if (!res.valid) {
      pushToast({
        title: "无法切换回可视化模式",
        description: res.error ?? "当前 Wirefilter 表达式存在语法错误，请先修正",
        tone: "warning",
      });
      return;
    }
    if (!res.canRepresentInVisual || !res.visualDraft) {
      pushToast({
        title: "保留表达式代码模式",
        description: res.visualReason ?? "当前表达式包含超出可视化层级的高级语法",
        tone: "info",
      });
      return;
    }
    props.onChangeVisual(res.visualDraft, res.normalized);
    props.onChangeMode("visual");
  };

  const openProcessPicker = (groupId: string | null, row: VisualConditionRow) => {
    procSearch.set("");
    if (runningProcesses().length === 0) {
      void refreshRunningProcesses();
    }
    pickerTarget.set({ groupId, rowId: row.id, field: row.field });
  };

  const findRow = (groupId: string | null, rowId: string): VisualConditionRow | null => {
    if (groupId === null) {
      return props.visualDraft.conditions.find((r) => r.id === rowId) ?? null;
    }
    const grp = props.visualDraft.groups.find((g) => g.id === groupId);
    return grp?.conditions.find((r) => r.id === rowId) ?? null;
  };

  function ConditionRowView(rowProps: { groupId: string | null; rowId: string }) {
    const row = () => findRow(rowProps.groupId, rowProps.rowId);
    const initialRow = findRow(rowProps.groupId, rowProps.rowId);
    const initialKind = initialRow ? getVisualFieldDef(initialRow.field).valueKind : "port";

    const stableKind = signal(initialKind);
    effect(() => {
      const cur = row();
      if (!cur) return;
      const k = getVisualFieldDef(cur.field).valueKind;
      if (k !== stableKind()) stableKind.set(k);
    });

    const showIpQuickPills = signal(
      initialKind === "ip" && (initialRow?.op === "in" || initialRow?.op === "not_in"),
    );
    effect(() => {
      const cur = row();
      const next =
        Boolean(cur) &&
        stableKind() === "ip" &&
        (cur!.op === "in" || cur!.op === "not_in");
      if (next !== showIpQuickPills()) showIpQuickPills.set(next);
    });

    const showPortQuickPill = signal(
      initialKind === "port" && (initialRow?.op === "in" || initialRow?.op === "not_in"),
    );
    effect(() => {
      const cur = row();
      const next =
        Boolean(cur) &&
        stableKind() === "port" &&
        (cur!.op === "in" || cur!.op === "not_in");
      if (next !== showPortQuickPill()) showPortQuickPill.set(next);
    });

    const def = () => getVisualFieldDef(row()?.field ?? "dst.port");
    const opItems = () =>
      def().operators.map((op) => ({
        value: op,
        title: VISUAL_OPERATOR_LABELS[op],
      }));

    return (
      <View class="rounded-[10px] bg-black/[0.028] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] px-2.5 py-2 flex-row items-center gap-2 flex-wrap">
        <View class="w-[202px] shrink-0">
          <UiSelect
            searchable
            value={row()?.field ?? "dst.port"}
            items={FIELD_SELECT_ITEMS}
            accessibilityLabel="匹配字段"
            onChange={(nextFieldId) => {
              const nextField = nextFieldId as VisualFieldId;
              const nextDef = getVisualFieldDef(nextField);
              patchRow(rowProps.groupId, rowProps.rowId, (prev) => {
                const keepOp = nextDef.operators.includes(prev.op)
                  ? prev.op
                  : nextDef.operators[0]!;
                const nextValue =
                  nextDef.valueKind === "proto" ||
                  nextDef.valueKind === "dir" ||
                  nextDef.valueKind === "ipver" ||
                  nextDef.valueKind === "bool"
                    ? nextDef.defaultValue
                    : getVisualFieldDef(prev.field).valueKind === nextDef.valueKind
                      ? prev.value
                      : nextDef.defaultValue;
                return { ...prev, field: nextField, op: keepOp, value: nextValue };
              });
            }}
          />
        </View>

        <View class="w-[138px] shrink-0">
          <UiSelect
            value={row()?.op ?? "eq"}
            items={opItems()}
            accessibilityLabel="比较运算符"
            onChange={(nextOp) => {
              patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({
                ...prev,
                op: nextOp as VisualOperator,
              }));
            }}
          />
        </View>

        {stableKind() === "bool" ? (
          <View class="flex-1 min-w-[140px] h-[34px] px-3 rounded-[9px] bg-black/[0.02] dark:bg-white/[0.03] border border-dashed border-black/[0.08] dark:border-white/[0.1] justify-center">
            <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D] truncate">
              {row()?.op === "is_false" ? "条件不成立（not 取反）" : "条件成立时命中（无需输入）"}
            </Text>
          </View>
        ) : stableKind() === "proto" ? (
          <View class="flex-1 min-w-[140px]">
            <UiSelect
              value={row()?.value || "tcp"}
              items={[
                { value: "tcp", title: "TCP" },
                { value: "udp", title: "UDP" },
                { value: "icmp", title: "ICMP" },
                { value: "icmpv6", title: "ICMPv6" },
              ]}
              accessibilityLabel="协议值"
              onChange={(val) =>
                patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({ ...prev, value: val }))
              }
            />
          </View>
        ) : stableKind() === "dir" ? (
          <View class="flex-1 min-w-[140px]">
            <UiSelect
              value={row()?.value || "outbound"}
              items={[
                { value: "outbound", title: "出站 (outbound)" },
                { value: "inbound", title: "入站 (inbound)" },
              ]}
              accessibilityLabel="方向值"
              onChange={(val) =>
                patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({ ...prev, value: val }))
              }
            />
          </View>
        ) : stableKind() === "ipver" ? (
          <View class="flex-1 min-w-[140px]">
            <UiSelect
              value={row()?.value || "4"}
              items={[
                { value: "4", title: "IPv4" },
                { value: "6", title: "IPv6" },
              ]}
              accessibilityLabel="IP 版本"
              onChange={(val) =>
                patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({ ...prev, value: val }))
              }
            />
          </View>
        ) : (
          <View class="flex-1 min-w-[170px] flex-row items-center gap-1.5">
            <UiInput
              class="flex-1 min-w-0"
              value={row()?.value ?? ""}
              placeholder={def().placeholder}
              accessibilityLabel={`${def().label} 匹配值`}
              onChange={(val) =>
                patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({ ...prev, value: val }))
              }
            />

            {stableKind() === "process" && (
              <UiButton
                size="xs"
                variant="secondary"
                icon="appWindow"
                label="选进程"
                onPress={() => {
                  const cur = row();
                  if (cur) openProcessPicker(rowProps.groupId, cur);
                }}
              />
            )}

            {stableKind() === "path" && (
              <UiButton
                size="xs"
                variant="secondary"
                icon="file"
                label="浏览"
                onPress={async () => {
                  const picked = await pickExecutablePath();
                  if (picked) {
                    patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({
                      ...prev,
                      value: picked,
                    }));
                  }
                }}
              />
            )}

            {showIpQuickPills() && (
              <View class="flex-row items-center gap-1 shrink-0">
                <UiButton
                  size="xs"
                  variant="ghost"
                  label="$lan"
                  onPress={() =>
                    patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({
                      ...prev,
                      value: "$lan",
                    }))
                  }
                />
                <UiButton
                  size="xs"
                  variant="ghost"
                  label="$public"
                  onPress={() =>
                    patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({
                      ...prev,
                      value: "$public",
                    }))
                  }
                />
              </View>
            )}

            {showPortQuickPill() && (
              <UiButton
                size="xs"
                variant="ghost"
                label="80 443"
                onPress={() =>
                  patchRow(rowProps.groupId, rowProps.rowId, (prev) => ({
                    ...prev,
                    value: "80 443",
                  }))
                }
              />
            )}
          </View>
        )}

        <View class="flex-row items-center gap-0.5 shrink-0">
          <CircularIconButton
            icon="copy"
            size="sm"
            variant="ghost"
            accessibilityLabel="复制条件"
            onPress={() => duplicateRow(rowProps.groupId, rowProps.rowId)}
          />
          <CircularIconButton
            icon="x"
            size="sm"
            variant="ghost"
            accessibilityLabel="删除条件"
            disabled={totalRowCount() <= 1}
            onPress={() => removeRow(rowProps.groupId, rowProps.rowId)}
          />
        </View>
      </View>
    );
  }

  const filteredProcesses = () => {
    const q = procSearch().trim().toLowerCase();
    const list = runningProcesses();
    if (!q) return list.slice(0, 60);
    return list
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.exePath.toLowerCase().includes(q) ||
          String(p.pid).includes(q),
      )
      .slice(0, 60);
  };

  return (
    <View class="flex-col gap-2.5">
      {/* Header & Mode Switcher */}
      <View class="flex-row items-center justify-between gap-2 flex-wrap">
        <View class="flex-row items-center gap-2 flex-wrap">
          <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
            匹配条件模式
          </Text>
          <UiBadge label="Cloudflare Wirefilter" tone="primary" icon="code" />
          <UiBadge
            label={
              liveMatches().total > 0
                ? `命中本机 ${liveMatches().hit} / ${liveMatches().total} 连接`
                : "暂无活跃连接"
            }
            tone={liveMatches().hit > 0 ? "success" : "neutral"}
          />
          {liveMatches().total > 0 && (
            <UiButton
              size="xs"
              variant="ghost"
              icon={showMatchedPreview() ? "chevronUp" : "chevronDown"}
              label={showMatchedPreview() ? "收起命中" : "查看命中"}
              onPress={() => showMatchedPreview.update((v) => !v)}
            />
          )}
        </View>

        <AppleSegmented<"visual" | "expression">
          size="sm"
          class="w-[320px]"
          value={props.mode}
          options={[
            { value: "visual", label: "可视化构建" },
            { value: "expression", label: "表达式代码 (Wirefilter)" },
          ]}
          onChange={switchMode}
        />
      </View>

      {/* Collapsible Live Matched Connections Preview */}
      {showMatchedPreview() && (
        <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-2.5 flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[11px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              实时连接命中预览（{liveMatches().hit} 条匹配，展示前 {liveMatches().samples.length} 条）
            </Text>
            <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#8E8E93]">
              基于 Wirefilter 引擎实时求值
            </Text>
          </View>
          {liveMatches().samples.length === 0 ? (
            <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">
              当前规则暂未命中活跃连接（可调整端口、进程或方向条件即时试跑）。
            </Text>
          ) : (
            <View class="flex-col gap-1">
              {liveMatches().samples.map((conn) => (
                <View class="flex-row items-center justify-between gap-2 px-2 py-1 rounded-[7px] bg-white/60 dark:bg-white/[0.04]">
                  <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                    <UiBadge label={conn.protocol} tone="neutral" />
                    <Text class="text-[11.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] shrink-0">
                      {conn.appName}
                    </Text>
                    <Text
                      class="text-[11px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate"
                      style={TABULAR_NUMS_STYLE}
                    >
                      :{conn.localPort} → {conn.remoteAddr}:{conn.remotePort}
                    </Text>
                  </View>
                  <Text
                    class="text-[10.5px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0"
                    style={TABULAR_NUMS_STYLE}
                  >
                    PID {conn.pid}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {activeMode() === "visual" ? (
        <View class="flex-col gap-2.5">
          {/* Scene Templates Strip */}
          <View class="flex-row items-center gap-1.5 flex-wrap">
            <Text class="text-[11px] font-medium text-[#5C5C62] dark:text-[#98989D] mr-0.5">
              常用场景模板：
            </Text>
            {SCENE_TEMPLATES.map((tpl) => (
              <UiButton
                size="xs"
                variant="secondary"
                label={tpl.label}
                onPress={() => commitDraft(tpl.build())}
              />
            ))}
          </View>

          {/* Root Condition Group */}
          <View class="rounded-[12px] border border-black/[0.07] dark:border-white/[0.09] bg-black/[0.015] dark:bg-white/[0.025] p-2.5 flex-col gap-2">
            <View class="flex-row items-center justify-between gap-2 flex-wrap">
              <View class="flex-row items-center gap-2">
                <Text class="text-[11.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  组合方式
                </Text>
                <AppleSegmented<VisualCombinator>
                  size="sm"
                  class="w-[216px]"
                  value={props.visualDraft.combinator}
                  options={[
                    { value: "and", label: "全部满足 (AND)" },
                    { value: "or", label: "满足任一 (OR)" },
                  ]}
                  onChange={(combinator) =>
                    commitDraft({ ...props.visualDraft, combinator })
                  }
                />
              </View>

              <View class="flex-row items-center gap-1.5">
                <UiButton
                  size="xs"
                  variant="secondary"
                  icon="plus"
                  label="添加条件"
                  onPress={() => addRootCondition("dst.port")}
                />
                <UiButton
                  size="xs"
                  variant="secondary"
                  icon="layers"
                  label="添加条件组"
                  onPress={addSubGroup}
                />
              </View>
            </View>

            <View class="flex-col gap-1.5">
              {visualStructure().condIds.map((rowId) => (
                <ConditionRowView groupId={null} rowId={rowId} />
              ))}
            </View>

            {/* Sub-groups (2nd level AND/OR) */}
            {visualStructure().groups.map((grp, idx) => {
              const liveGrp = () => props.visualDraft.groups.find((g) => g.id === grp.id);
              return (
                <View class="ml-2 pl-2.5 border-l-2 border-[#007AFF]/45 dark:border-[#0A84FF]/50 flex-col gap-1.5 pt-0.5">
                  <View class="flex-row items-center justify-between gap-2 flex-wrap pr-2.5">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[11px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                        子条件组 #{idx + 1}
                      </Text>
                      <AppleSegmented<VisualCombinator>
                        size="sm"
                        class="w-[186px]"
                        value={liveGrp()?.combinator ?? "or"}
                        options={[
                          { value: "and", label: "且 (AND)" },
                          { value: "or", label: "或 (OR)" },
                        ]}
                        onChange={(combinator) =>
                          updateSubGroup(grp.id, (prev) => ({ ...prev, combinator }))
                        }
                      />
                    </View>

                    <View class="flex-row items-center gap-1">
                      <UiButton
                        size="xs"
                        variant="ghost"
                        icon="plus"
                        label="加子条件"
                        onPress={() =>
                          updateSubGroup(grp.id, (prev) => ({
                            ...prev,
                            conditions: [...prev.conditions, createVisualCondition("dst.port")],
                          }))
                        }
                      />
                      <CircularIconButton
                        icon="trash"
                        size="sm"
                        variant="ghost"
                        accessibilityLabel="删除条件组"
                        onPress={() => removeSubGroup(grp.id)}
                      />
                    </View>
                  </View>

                  <View class="flex-col gap-1.5">
                    {grp.condIds.map((rowId) => (
                      <ConditionRowView groupId={grp.id} rowId={rowId} />
                    ))}
                  </View>
                </View>
              );
            })}
          </View>

          {/* Generated Official Wirefilter Preview & Real-Time Validation */}
          <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] p-2.5 flex-col gap-1.5">
            <View class="flex-row items-center justify-between gap-2 flex-wrap">
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Icon
                  name={validation().valid ? "check" : "shieldAlert"}
                  size={13}
                  color={
                    validation().valid
                      ? dark()
                        ? "#30D158"
                        : "#1F7A35"
                      : dark()
                        ? "#FF6961"
                        : "#C92A22"
                  }
                />
                <Text
                  class={`text-[11px] font-medium truncate ${
                    validation().valid
                      ? "text-[#1F7A35] dark:text-[#30D158]"
                      : "text-[#C92A22] dark:text-[#FF6961]"
                  }`}
                >
                  {validation().valid
                    ? `Wirefilter AST 校验通过 · ${validation().fieldCount} 个匹配条件`
                    : `第 ${validation().errorCol} 列: ${validation().error}`}
                </Text>
              </View>

              <UiButton
                size="xs"
                variant="ghost"
                icon="code"
                label="切到代码微调"
                onPress={() => switchMode("expression")}
              />
            </View>

            <Text
              class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]"
              style={TABULAR_NUMS_STYLE}
            >
              {generatedPreview()}
            </Text>
          </View>
        </View>
      ) : (
        <View class="flex-col gap-2.5">
          <UiInput
            multiline
            code
            value={props.expression}
            invalid={!validation().valid}
            placeholder='例如: app == "chrome.exe" and (dst.port in {80 443 8000..9000} or not dst.ip in $lan)'
            accessibilityLabel="过滤表达式代码"
            onChange={(v) => props.onChangeExpression(v)}
          />

          <View class="flex-row items-center justify-between gap-2 flex-wrap">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Icon
                name={validation().valid ? "check" : "shieldAlert"}
                size={13}
                color={
                  validation().valid
                    ? dark()
                      ? "#30D158"
                      : "#1F7A35"
                    : dark()
                      ? "#FF6961"
                      : "#C92A22"
                }
              />
              <Text
                class={`text-[11.5px] flex-1 truncate ${
                  validation().valid
                    ? "text-[#1F7A35] dark:text-[#30D158]"
                    : "text-[#C92A22] dark:text-[#FF6961]"
                }`}
              >
                {validation().valid
                  ? `Wirefilter AST 校验通过 · ${validation().fieldCount} 个匹配条件 · 命中 ${liveMatches().hit}/${liveMatches().total}`
                  : `第 ${validation().errorCol} 列: ${validation().error}`}
              </Text>
            </View>

            <View class="flex-row items-center gap-1.5 shrink-0">
              {validation().valid && (
                <UiButton
                  size="xs"
                  variant="secondary"
                  label="格式化"
                  onPress={() => {
                    const formatted = formatExpression(props.expression);
                    if (formatted) props.onChangeExpression(formatted);
                  }}
                />
              )}
              {validation().valid && validation().canRepresentInVisual && (
                <UiButton
                  size="xs"
                  variant="secondary"
                  icon="sliders"
                  label="转回可视化"
                  onPress={() => switchMode("visual")}
                />
              )}
              <UiButton
                size="xs"
                variant="ghost"
                icon="info"
                label={showSyntaxRef() ? "收起语法" : "语法速查"}
                onPress={() => showSyntaxRef.update((v) => !v)}
              />
            </View>
          </View>

          {validation().valid && !validation().canRepresentInVisual && validation().visualReason && (
            <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
              提示：{validation().visualReason}
            </Text>
          )}

          <View class="flex-col gap-1.5">
            <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">快速插入 Wirefilter 片段：</Text>
            <View class="flex-row flex-wrap gap-1.5">
              {EXPR_SNIPPETS.map((item) => (
                <UiButton
                  size="xs"
                  variant="secondary"
                  label={item.label}
                  onPress={() => {
                    const current = props.expression.trim();
                    const next = current ? `${current} and ${item.snippet}` : item.snippet;
                    props.onChangeExpression(next);
                  }}
                />
              ))}
            </View>
          </View>

          {showSyntaxRef() && (
            <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-2.5 flex-col gap-1.5">
              {SYNTAX_GUIDE_ITEMS.map((item) => (
                <View class="flex-row items-start gap-2">
                  <Text class="text-[11px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] w-[96px] shrink-0">
                    {item.title}
                  </Text>
                  <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#AEAEB2] flex-1">
                    {item.desc}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {/* Compact Running Process Picker Dialog for Process Fields */}
      <UiDialog
        open={pickerTarget() !== null}
        onOpenChange={(open) => {
          if (!open) pickerTarget.set(null);
        }}
        title="从运行中进程选择目标"
        widthClass="w-[540px] max-w-[92%]"
      >
        <View class="flex-col gap-2.5">
          <View class="flex-row items-center gap-2">
            <UiInput
              class="flex-1"
              value={procSearch()}
              icon="search"
              placeholder="搜索进程名、路径或 PID…"
              onChange={(v) => procSearch.set(v)}
            />
            <UiButton
              size="sm"
              variant="secondary"
              icon="rotateCcw"
              label={processesLoading() ? "扫描中…" : "刷新"}
              onPress={() => void refreshRunningProcesses()}
            />
          </View>

          <Scroll class="h-[280px]" contentClass="flex-col gap-1.5 pr-1">
            {filteredProcesses().map((p) => (
              <View
                role="button"
                onPress={() => {
                  const target = pickerTarget();
                  if (!target) return;
                  const val = target.field === "proc.path" ? p.exePath : p.name;
                  patchRow(target.groupId, target.rowId, (prev) => ({ ...prev, value: val }));
                  pickerTarget.set(null);
                }}
                class="rounded-[9px] px-3 py-2 bg-black/[0.025] dark:bg-white/[0.04] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] flex-row items-center justify-between gap-2"
              >
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-[12.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                    {p.name}
                  </Text>
                  <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#8E8E93] truncate">
                    {p.exePath}
                  </Text>
                </View>
                <Text
                  class="text-[11px] text-[#5C5C62] dark:text-[#8E8E93] shrink-0"
                  style={TABULAR_NUMS_STYLE}
                >
                  PID {p.pid}
                </Text>
              </View>
            ))}
          </Scroll>
        </View>
      </UiDialog>
    </View>
  );
}
