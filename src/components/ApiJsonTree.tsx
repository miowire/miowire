import { Clipboard, Scroll, Text, View, signal } from "nsh";
import { stringifyJsonScalar } from "../store/apiJsonTools";
import {
  addQuickAssertionFromTree,
  addQuickExtractionFromTree,
} from "../store/apiStore";
import { pushToast } from "../store/miowireStore";
import { Icon, TABULAR_NUMS_STYLE, UiContextMenu, UiMenuItem, UiMenuSeparator, isDark } from "../ui";

interface JsonTreeRow {
  path: string;
  keyLabel: string;
  depth: number;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  summary: string;
  scalarStr: string;
  expandable: boolean;
}

function buildJsonTreeRows(
  root: unknown,
  collapsedPaths: Set<string>,
  filterQuery: string,
  maxRows = 1200,
): { rows: JsonTreeRow[]; totalTruncated: boolean } {
  const rows: JsonTreeRow[] = [];
  const kw = filterQuery.trim().toLowerCase();
  let truncated = false;

  const visit = (val: unknown, path: string, keyLabel: string, depth: number) => {
    if (rows.length >= maxRows) {
      truncated = true;
      return;
    }
    const isArr = Array.isArray(val);
    const isObj = val !== null && typeof val === "object" && !isArr;
    const expandable = isArr || isObj;
    let kind: JsonTreeRow["kind"] = "null";
    let summary = "";
    let scalarStr = "";

    if (isArr) {
      kind = "array";
      summary = `[ ${val.length} items ]`;
      scalarStr = JSON.stringify(val);
    } else if (isObj) {
      const keys = Object.keys(val as Record<string, unknown>);
      kind = "object";
      summary = `{ ${keys.length} fields }`;
      scalarStr = JSON.stringify(val);
    } else if (typeof val === "string") {
      kind = "string";
      scalarStr = val;
      summary = JSON.stringify(val);
    } else if (typeof val === "number") {
      kind = "number";
      scalarStr = String(val);
      summary = scalarStr;
    } else if (typeof val === "boolean") {
      kind = "boolean";
      scalarStr = String(val);
      summary = scalarStr;
    } else {
      kind = "null";
      scalarStr = "null";
      summary = "null";
    }

    const matchesFilter =
      !kw ||
      path.toLowerCase().includes(kw) ||
      keyLabel.toLowerCase().includes(kw) ||
      summary.toLowerCase().includes(kw);

    if (matchesFilter || expandable) {
      if (!kw || matchesFilter) {
        rows.push({
          path,
          keyLabel,
          depth,
          kind,
          summary,
          scalarStr: stringifyJsonScalar(val),
          expandable,
        });
      }
    }

    if (expandable && (!collapsedPaths.has(path) || Boolean(kw))) {
      if (isArr) {
        for (let i = 0; i < val.length; i += 1) {
          visit(val[i], `${path}[${i}]`, `[${i}]`, depth + 1);
          if (rows.length >= maxRows) break;
        }
      } else if (isObj) {
        const rec = val as Record<string, unknown>;
        for (const k of Object.keys(rec)) {
          const childPath = /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)
            ? `${path}.${k}`
            : `${path}[${JSON.stringify(k)}]`;
          visit(rec[k], childPath, k, depth + 1);
          if (rows.length >= maxRows) break;
        }
      }
    }
  };

  visit(root, "$", "$", 0);
  return { rows, totalTruncated: truncated };
}

function scalarColor(kind: JsonTreeRow["kind"], dark: boolean): string {
  switch (kind) {
    case "string":
      return dark ? "#30D158" : "#1D7A34";
    case "number":
      return dark ? "#64D2FF" : "#0066CC";
    case "boolean":
      return dark ? "#BF5AF2" : "#9E35CE";
    case "null":
      return dark ? "#8E8E93" : "#6E6E73";
    default:
      return dark ? "#8E8E93" : "#5C5C62";
  }
}

export function ApiJsonTree(props: {
  rawJson: string;
  filterText?: string;
}) {
  const dark = () => isDark();
  const collapsed = signal<Set<string>>(new Set());

  const parsed = (): { ok: true; data: unknown } | { ok: false } => {
    try {
      return { ok: true, data: JSON.parse(props.rawJson) };
    } catch {
      return { ok: false };
    }
  };

  const toggleNode = (path: string) => {
    const next = new Set(collapsed());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    collapsed.set(next);
  };

  const p = parsed();
  if (!p.ok) {
    return (
      <View class="flex-1 items-center justify-center p-6">
        <Text class="text-[12px] text-[#8E8E93]">
          当前响应体不是有效 JSON，请切换 Pretty 或 Raw 视图查看。
        </Text>
      </View>
    );
  }

  const built = () => buildJsonTreeRows(p.data, collapsed(), props.filterText ?? "");

  return (
    <View class="flex-1 min-h-0 flex-col">
      <View class="h-[26px] px-2.5 border-b border-black/[0.05] dark:border-white/[0.06] flex-row items-center justify-between gap-2 shrink-0">
        <Text class="flex-1 min-w-0 truncate text-[10.5px] text-[#8E8E93]" style={TABULAR_NUMS_STYLE}>
          右键或点击右侧操作可复制 JSONPath、一键添加断言或提取变量
        </Text>
        <View class="flex-row items-center gap-1.5 shrink-0">
          <View
            role="button"
            accessible
            accessibilityLabel="全部展开"
            onPress={() => collapsed.set(new Set())}
            class="px-1.5 py-0.5 rounded-[4px] hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#AEAEB2]">展开</Text>
          </View>
          <View
            role="button"
            accessible
            accessibilityLabel="全部折叠"
            onPress={() => {
              const allParents = new Set(
                built()
                  .rows.filter((r) => r.expandable && r.depth > 0)
                  .map((r) => r.path),
              );
              collapsed.set(allParents);
            }}
            class="px-1.5 py-0.5 rounded-[4px] hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#AEAEB2]">折叠</Text>
          </View>
        </View>
      </View>

      <Scroll class="flex-1 min-h-0" contentClass="py-1 flex-col">
        {built().rows.map((row) => {
          const isCollapsed = collapsed().has(row.path);
          const leafKey = row.keyLabel.replace(/^\[|\]$/g, "") || "val";
          return (
            <UiContextMenu
              trigger={
                <View class="group min-h-[24px] px-2 flex-row items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
                  <View
                    class="flex-1 min-w-0 flex-row items-center gap-1"
                    style={{ paddingLeft: row.depth * 14 }}
                  >
                    {row.expandable ? (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`展开或折叠 ${row.keyLabel}`}
                        onPress={() => toggleNode(row.path)}
                        class="w-[16px] h-[16px] items-center justify-center shrink-0"
                      >
                        <Icon
                          name={isCollapsed ? "chevronRight" : "chevronDown"}
                          size={11}
                          color={dark() ? "#98989D" : "#5C5C62"}
                        />
                      </View>
                    ) : (
                      <View class="w-[16px] shrink-0" />
                    )}

                    <Text class="text-[12px] font-mono font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] shrink-0">
                      {row.keyLabel}
                    </Text>
                    <Text class="text-[12px] font-mono text-[#8E8E93] shrink-0">:</Text>
                    <Text
                      class="text-[12px] font-mono truncate flex-1 min-w-0"
                      style={{ color: scalarColor(row.kind, dark()) }}
                    >
                      {row.summary}
                    </Text>
                  </View>

                  {!row.expandable && (
                    <View class="flex-row items-center gap-1 opacity-0 group-hover:opacity-100 shrink-0">
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`对 ${row.path} 添加断言`}
                        onPress={() => addQuickAssertionFromTree(row.path, row.scalarStr, leafKey)}
                        class="px-1.5 py-0.5 rounded-[4px] bg-black/[0.05] hover:bg-black/[0.10] dark:bg-white/[0.08] dark:hover:bg-white/[0.15]"
                      >
                        <Text class="text-[10px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                          + 断言
                        </Text>
                      </View>
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`提取 ${row.path} 为变量`}
                        onPress={() => addQuickExtractionFromTree(row.path, leafKey, row.scalarStr)}
                        class="px-1.5 py-0.5 rounded-[4px] bg-[#007AFF]/12 hover:bg-[#007AFF]/20 dark:bg-[#0A84FF]/20"
                      >
                        <Text class="text-[10px] font-medium text-[#007AFF] dark:text-[#64D2FF]">
                          + 变量
                        </Text>
                      </View>
                    </View>
                  )}
                </View>
              }
            >
              <UiMenuItem
                label="复制值"
                icon="copy"
                onSelect={async () => {
                  await Clipboard.writeText(row.scalarStr);
                  pushToast({ title: "已复制字段值", description: row.scalarStr.slice(0, 60), tone: "info" });
                }}
              />
              <UiMenuItem
                label={`复制 JSONPath (${row.path})`}
                icon="code"
                onSelect={async () => {
                  await Clipboard.writeText(row.path);
                  pushToast({ title: "已复制 JSONPath", description: row.path, tone: "info" });
                }}
              />
              <UiMenuSeparator />
              <UiMenuItem
                label="添加 JSONPath 断言"
                icon="check"
                onSelect={() => addQuickAssertionFromTree(row.path, row.scalarStr, leafKey)}
              />
              <UiMenuItem
                label="提取到运行时变量"
                icon="zap"
                onSelect={() => addQuickExtractionFromTree(row.path, leafKey, row.scalarStr)}
              />
            </UiContextMenu>
          );
        })}

        {built().totalTruncated && (
          <View class="px-3 py-1.5">
            <Text class="text-[11px] text-[#8E8E93]">
              树节点超过 1200 条已截断展示，可使用 JSONPath 过滤定位深层字段。
            </Text>
          </View>
        )}
      </Scroll>
    </View>
  );
}
