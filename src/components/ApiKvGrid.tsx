import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { Input } from "nsh/base";
import type { ApiKeyValueRow } from "../types/api";
import { nextApiId } from "../store/apiParsers";
import { pushToast } from "../store/miowireStore";
import { ApiCodeEditor } from "./ApiCodeEditor";
import {
  Icon,
  UiCheckbox,
  UiMenu,
  UiMenuItem,
  UiToolbarIconButton,
  isDark,
} from "../ui";

export const COMMON_HTTP_HEADERS: Array<{ key: string; value: string; description: string }> = [
  { key: "Content-Type", value: "application/json", description: "JSON 请求体格式" },
  { key: "Accept", value: "application/json", description: "期望返回 JSON" },
  { key: "Authorization", value: "Bearer {{token}}", description: "Bearer 令牌鉴权" },
  { key: "Cache-Control", value: "no-cache", description: "禁用服务端/代理缓存" },
  { key: "User-Agent", value: "MioWire-API/0.1", description: "客户端标识" },
  { key: "X-Requested-With", value: "XMLHttpRequest", description: "Ajax 请求标识" },
];

export function GridCellInput(props: {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  mono?: boolean;
  accessibilityLabel: string;
  testID?: string;
  onChange: (value: string) => void;
  class?: string;
}) {
  let revCount = 0;
  let lastSynced = props.value;

  const rev = computed(() => {
    const v = props.value;
    if (v !== lastSynced) {
      lastSynced = v;
      revCount += 1;
    }
    return revCount;
  });

  return (
    <View class={`flex-1 min-w-0 justify-center ${props.class ?? ""}`}>
      {[rev()].map(() => (
        <Input
          testID={props.testID}
          defaultValue={lastSynced}
          placeholder={props.placeholder}
          autoCorrect={false}
          autoCapitalize="none"
          readonly={props.disabled || props.readOnly}
          accessibilityLabel={props.accessibilityLabel}
          onChange={({ value }) => {
            lastSynced = value;
            props.onChange(value);
          }}
          class={`w-full h-[26px] px-2 text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7] ${
            props.mono ? "font-mono" : ""
          }`}
        />
      ))}
    </View>
  );
}

export interface ApiKvGridProps {
  title?: string;
  rows: () => ApiKeyValueRow[];
  onChange: (rows: ApiKeyValueRow[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  descPlaceholder?: string;
  keyHeader?: string;
  valueHeader?: string;
  descHeader?: string;
  lockedKeys?: boolean;
  presetHeaders?: boolean;
  quickChips?: Array<{ label: string; key: string; value: string; description?: string }>;
}

/** CyberAPI / Reqable-style 1px border-collapsed Key-Value spreadsheet grid with local bulk toggle. */
export function ApiKvGrid(props: ApiKvGridProps) {
  const dark = () => isDark();
  // Local signal per grid instance (never leaks bulk toggle to sibling tabs)
  const bulkMode = signal(false);
  const bulkDraft = signal("");
  let bulkSyncTimer: ReturnType<typeof setTimeout> | null = null;

  const toBulkText = (rows: ApiKeyValueRow[]): string =>
    rows
      .filter((r) => r.key.trim() || r.value.trim() || (r.description ?? "").trim())
      .map((r) => {
        const prefix = r.enabled ? "" : "// ";
        const desc = (r.description ?? "").trim() ? ` // ${r.description!.trim()}` : "";
        return `${prefix}${r.key}: ${r.value}${desc}`;
      })
      .join("\n");

  const applyBulkText = (text: string) => {
    const next: ApiKeyValueRow[] = [];
    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line) continue;
      let enabled = true;
      if (line.startsWith("//") || line.startsWith("#")) {
        enabled = false;
        line = line.replace(/^(\/\/|#)\s*/, "");
      }
      let desc = "";
      const commentIdx = line.indexOf(" // ");
      if (commentIdx >= 0) {
        desc = line.slice(commentIdx + 4).trim();
        line = line.slice(0, commentIdx);
      }
      const colonIdx = line.indexOf(":");
      const eqIdx = line.indexOf("=");
      const sep =
        colonIdx > 0 && (eqIdx < 0 || colonIdx < eqIdx)
          ? colonIdx
          : eqIdx > 0
            ? eqIdx
            : -1;
      if (sep <= 0) continue;
      next.push({
        id: nextApiId("kv"),
        enabled,
        key: line.slice(0, sep).trim(),
        value: line.slice(sep + 1).trim(),
        description: desc || undefined,
      });
    }
    props.onChange(next);
  };

  const flushBulkDraft = () => {
    if (bulkSyncTimer !== null) {
      clearTimeout(bulkSyncTimer);
      bulkSyncTimer = null;
      applyBulkText(bulkDraft());
    }
  };

  const scheduleBulkApply = (text: string) => {
    bulkDraft.set(text);
    if (bulkSyncTimer !== null) clearTimeout(bulkSyncTimer);
    bulkSyncTimer = setTimeout(() => {
      bulkSyncTimer = null;
      applyBulkText(text);
    }, 150);
  };

  const toggleBulkMode = () => {
    if (bulkMode()) {
      flushBulkDraft();
      bulkMode.set(false);
    } else {
      bulkDraft.set(toBulkText(props.rows()));
      bulkMode.set(true);
    }
  };

  const rowsWithTrailingBlank = computed((): ApiKeyValueRow[] => {
    const base = props.rows();
    if (props.lockedKeys) return base;
    const last = base[base.length - 1];
    if (
      base.length === 0 ||
      (last && (last.key !== "" || last.value !== "" || (last.description ?? "") !== ""))
    ) {
      return [...base, { id: "__blank__", enabled: true, key: "", value: "", description: "" }];
    }
    return base;
  });

  const updateRowAt = (idx: number, patch: Partial<ApiKeyValueRow>) => {
    const base = props.rows();
    if (idx >= base.length) {
      if (!patch.key && !patch.value && !patch.description) return;
      props.onChange([
        ...base,
        {
          id: nextApiId("kv"),
          enabled: patch.enabled ?? true,
          key: patch.key ?? "",
          value: patch.value ?? "",
          description: patch.description,
        },
      ]);
      return;
    }
    const next = base.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    props.onChange(next);
  };

  const insertPreset = (key: string, value: string, description?: string) => {
    const base = props.rows().filter((r) => r.key.trim() || r.value.trim());
    const idx = base.findIndex((r) => r.key.trim().toLowerCase() === key.toLowerCase());
    if (idx >= 0) {
      props.onChange(
        base.map((r, i) =>
          i === idx ? { ...r, enabled: true, value, description: description ?? r.description } : r,
        ),
      );
    } else {
      props.onChange([...base, { id: nextApiId("kv"), enabled: true, key, value, description }]);
    }
  };

  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";

  return (
    <View class="flex-1 min-h-0 flex-col">
      {/* Compact Header Toolbar */}
      <View class={`h-[30px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          {Boolean(props.title) && (
            <Text class="text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D] shrink-0 mr-1">
              {props.title}
            </Text>
          )}
          {props.quickChips?.map((chip) => (
            <View
              role="button"
              accessible
              accessibilityLabel={`快捷添加 ${chip.key}`}
              onPress={() => insertPreset(chip.key, chip.value, chip.description)}
              class="h-[20px] px-1.5 rounded-[5px] bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] items-center justify-center shrink-0"
            >
              <Text class="text-[10.5px] font-medium text-[#515156] dark:text-[#AEAEB2]">
                {chip.label}
              </Text>
            </View>
          ))}
        </View>

        <View class="flex-row items-center gap-1 shrink-0">
          {props.presetHeaders && (
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[230px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="插入常用请求头"
                  class="h-[22px] px-2 rounded-[5px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] flex-row items-center gap-1"
                >
                  <Icon name="plus" size={11} color={dark() ? "#AEAEB2" : "#515156"} />
                  <Text class="text-[10.5px] font-medium text-[#515156] dark:text-[#AEAEB2]">
                    常用 Header
                  </Text>
                </View>
              }
            >
              {COMMON_HTTP_HEADERS.map((h) => (
                <UiMenuItem
                  label={`${h.key}: ${h.value}`}
                  onSelect={() => insertPreset(h.key, h.value, h.description)}
                />
              ))}
            </UiMenu>
          )}

          {!props.lockedKeys && (
            <UiToolbarIconButton
              icon="code"
              active={bulkMode()}
              accessibilityLabel={bulkMode() ? "切换为表格模式" : "切换为批量文本模式"}
              tooltip={bulkMode() ? "表格模式" : "批量文本编辑 (key: value)"}
              onPress={toggleBulkMode}
            />
          )}

          {props.rows().some((r) => r.key.trim()) && (
            <UiToolbarIconButton
              icon="copy"
              accessibilityLabel="复制全部键值"
              tooltip="复制为文本"
              onPress={async () => {
                if (bulkMode()) flushBulkDraft();
                await Clipboard.writeText(bulkMode() ? bulkDraft() : toBulkText(props.rows()));
                pushToast({ title: "已复制参数列表", tone: "info" });
              }}
            />
          )}

          {!props.lockedKeys && (props.rows().some((r) => r.key.trim() || r.value.trim()) || (bulkMode() && bulkDraft().trim())) && (
            <UiToolbarIconButton
              icon="trash"
              accessibilityLabel="清空列表"
              tooltip="清空"
              onPress={() => {
                if (bulkSyncTimer !== null) {
                  clearTimeout(bulkSyncTimer);
                  bulkSyncTimer = null;
                }
                bulkDraft.set("");
                props.onChange([]);
              }}
            />
          )}
        </View>
      </View>

      {bulkMode() && !props.lockedKeys ? (
        <View class="flex-1 min-h-0 p-2 flex-col gap-1">
          <ApiCodeEditor
            value={bulkDraft()}
            language="text"
            softWrap
            placeholder={"每行一条，格式: Key: Value // 可选说明\n例如:\nAuthorization: Bearer {{token}} // 认证头\n// X-Debug: 1"}
            onChange={({ value }) => scheduleBulkApply(value)}
            accessibilityLabel="批量键值编辑器"
          />
        </View>
      ) : (
        <View class="flex-1 min-h-0 px-2.5 py-2 flex-col">
          <View class={`flex-1 min-h-0 flex-col rounded-[6px] border ${borderCls} overflow-hidden`}>
            {/* Contiguous 1px Table Column Header */}
            <View class={`h-[26px] flex-row items-center bg-black/[0.025] dark:bg-white/[0.03] border-b ${borderCls} shrink-0`}>
              <View class={`w-[30px] h-full items-center justify-center border-r ${borderCls}`}>
                <Icon name="check" size={10.5} color={dark() ? "#636366" : "#8E8E93"} />
              </View>
              <View class={`w-[25%] h-full justify-center px-2 border-r ${borderCls}`}>
                <Text class="text-[10.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93] truncate">
                  {props.keyHeader ?? props.keyPlaceholder}
                </Text>
              </View>
              <View class={`flex-1 min-w-0 h-full justify-center px-2 border-r ${borderCls}`}>
                <Text class="text-[10.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93] truncate">
                  {props.valueHeader ?? props.valuePlaceholder}
                </Text>
              </View>
              <View class={`w-[19%] h-full justify-center px-2 border-r ${borderCls}`}>
                <Text class="text-[10.5px] font-semibold text-[#5C5C62] dark:text-[#8E8E93] truncate">
                  {props.descHeader ?? props.descPlaceholder ?? "说明"}
                </Text>
              </View>
              <View class="w-[30px] h-full" />
            </View>

            <Scroll class="flex-1 min-h-0" contentClass="flex-col">
              {rowsWithTrailingBlank().map((row, idx) => {
                const isBlank = row.id === "__blank__";
                const rowDisabled = !isBlank && !row.enabled;
                return (
                  <View
                    class={`h-[30px] flex-row items-center border-b ${borderCls} ${
                      rowDisabled ? "opacity-45" : ""
                    }`}
                  >
                    <View class={`w-[30px] h-full items-center justify-center border-r ${borderCls} shrink-0`}>
                      {isBlank ? (
                        <Icon name="plus" size={11} color={dark() ? "#636366" : "#AEAEB2"} />
                      ) : (
                        <UiCheckbox
                          checked={row.enabled}
                          accessibilityLabel={`启用 ${row.key || `第 ${idx + 1} 项`}`}
                          onChange={(enabled) => updateRowAt(idx, { enabled })}
                        />
                      )}
                    </View>

                    <View class={`w-[25%] h-full flex-row items-center border-r ${borderCls} min-w-0`}>
                      <GridCellInput
                        value={row.key}
                        readOnly={props.lockedKeys}
                        mono
                        placeholder={isBlank ? `${props.keyPlaceholder} ${idx + 1}` : props.keyPlaceholder}
                        accessibilityLabel={`${props.keyPlaceholder} ${idx + 1}`}
                        onChange={(key) => updateRowAt(idx, { key })}
                      />
                    </View>

                    <View class={`flex-1 min-w-0 h-full flex-row items-center border-r ${borderCls}`}>
                      <GridCellInput
                        value={row.value}
                        mono
                        placeholder={isBlank ? `${props.valuePlaceholder} ${idx + 1}` : props.valuePlaceholder}
                        accessibilityLabel={`${props.valuePlaceholder} ${idx + 1}`}
                        onChange={(value) => updateRowAt(idx, { value })}
                      />
                    </View>

                    <View class={`w-[19%] h-full flex-row items-center border-r ${borderCls} min-w-0`}>
                      <GridCellInput
                        value={row.description ?? ""}
                        placeholder="说明…"
                        accessibilityLabel={`说明 ${idx + 1}`}
                        onChange={(description) => updateRowAt(idx, { description })}
                      />
                    </View>

                    <View class="w-[30px] h-full items-center justify-center shrink-0">
                      {!isBlank && !props.lockedKeys && (
                        <View
                          role="button"
                          accessible
                          accessibilityLabel={`删除 ${row.key || `第 ${idx + 1} 行`}`}
                          onPress={() => {
                            props.onChange(props.rows().filter((_, i) => i !== idx));
                          }}
                          class="w-[22px] h-[22px] rounded-[4px] items-center justify-center opacity-50 hover:opacity-100 hover:bg-black/[0.06] dark:hover:bg-white/[0.10]"
                        >
                          <Icon name="trash" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                        </View>
                      )}
                    </View>
                  </View>
                );
              })}
            </Scroll>
          </View>
        </View>
      )}
    </View>
  );
}
