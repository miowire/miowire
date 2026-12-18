import { Text, View, computed, effect, keymap, signal } from "nsh";
import { Menu, isAvailable as desktopAvailable, type MenuItem } from "nsh/desktop";
import {
  AppleCodeEditor,
  Icon,
  TABULAR_NUMS_STYLE,
  UiButton,
  UiInput,
  UiToolbarIconButton,
  isDark,
  type EditorContextMenuEvent,
  type EditorDecoration,
  type EditorDiagnostic,
  type EditorHoverEvent,
  type EditorProps,
  type EditorRef,
  type EditorSearch,
  type EditorSearchResult,
} from "../ui";
import {
  LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES,
  analyzeLargeTextProfile,
  buildEditorCompletions,
  computeJsSyntaxDiagnostics,
  computeJsonTemplateDiagnostics,
  computeTemplateDecorations,
  computeTemplateVarDiagnostics,
  formatJsScript,
  formatJsonWithTemplates,
  resolveEditorHoverCard,
  type ApiScriptScope,
  type EditorHoverCardModel,
} from "../store/editorIntelliSense";
import { getEnvMap, getGlobalsMap, getSecretVarKeySet } from "../store/apiStore";
import { pushToast } from "../store/miowireStore";

export interface ApiCodeEditorProps {
  value: string;
  onChange?: (event: { value: string }) => void;
  language?: string | null;
  readOnly?: boolean;
  softWrap?: boolean;
  placeholder?: string | null;
  accessibilityLabel?: string | null;
  testID?: string;
  class?: string;
  scriptScope?: ApiScriptScope;
  enableTemplateVars?: boolean;
  showStatusBar?: boolean;
  externalSearch?: EditorSearch | null;
  onExternalSearchChange?: (res: EditorSearchResult) => void;
  ref?: (ref: EditorRef) => void;
}

export function ApiCodeEditor(props: ApiCodeEditorProps) {
  const dark = () => isDark();
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";

  let editorRef: EditorRef | null = null;
  let unbindFocusKeys: (() => void) | null = null;
  let hoverSeq = 0;

  const findOpen = signal(false);
  const replaceOpen = signal(false);
  const findQuery = signal("");
  const debouncedFindQuery = signal("");
  const replaceQuery = signal("");
  const caseSensitive = signal(false);
  const regexMode = signal(false);
  const searchResult = signal<EditorSearchResult>({ count: 0, current: null });

  const hoverCard = signal<EditorHoverCardModel | null>(null);
  const hoverPos = signal<{ x: number; y: number } | null>(null);

  const lang = () => props.language ?? "text";
  const isJs = () => lang() === "javascript" || lang() === "typescript";
  const isJson = () => lang() === "json";
  const tplEnabled = () => Boolean(props.enableTemplateVars || (props.readOnly ? false : isJson() || lang() === "text"));

  const largeProfile = computed(() => analyzeLargeTextProfile(props.value ?? ""));
  const debouncedValue = signal<string>(props.value ?? "");
  let diagTimer: ReturnType<typeof setTimeout> | null = null;
  let lastScheduledText = props.value ?? "";

  effect(() => {
    const next = props.value ?? "";
    const ro = Boolean(props.readOnly);
    if (ro || next === lastScheduledText) return;
    lastScheduledText = next;
    if (diagTimer !== null) {
      clearTimeout(diagTimer);
      diagTimer = null;
    }
    if (next.length > LARGE_EDITOR_DIAGNOSTIC_LIMIT_BYTES) {
      queueMicrotask(() => debouncedValue.set(""));
      return;
    }
    const delay = next.length === 0 ? 10 : next.length > 64 * 1024 ? 260 : 140;
    diagTimer = setTimeout(() => {
      diagTimer = null;
      debouncedValue.set(next);
    }, delay);
  });

  let findTimer: ReturnType<typeof setTimeout> | null = null;
  const setFindQueryInput = (next: string) => {
    findQuery.set(next);
    if (findTimer !== null) {
      clearTimeout(findTimer);
      findTimer = null;
    }
    if (!next.trim()) {
      debouncedFindQuery.set("");
      return;
    }
    findTimer = setTimeout(() => {
      findTimer = null;
      debouncedFindQuery.set(next);
    }, 120);
  };

  const effectiveSearch = (): EditorSearch | null => {
    if (props.externalSearch !== undefined) return props.externalSearch;
    const q = debouncedFindQuery().trim();
    if (!findOpen() || !q) return null;
    return {
      query: q,
      caseSensitive: caseSensitive(),
      regex: regexMode(),
    };
  };

  const diagnosticsList = computed((): EditorDiagnostic[] => {
    if (props.readOnly || largeProfile().isLargeDiagnostics) return [];
    const text = debouncedValue();
    const envMap = getEnvMap();
    const globalsMap = getGlobalsMap();
    if (isJson()) {
      return computeJsonTemplateDiagnostics(text, envMap, globalsMap);
    }
    if (isJs()) {
      return computeJsSyntaxDiagnostics(text);
    }
    if (tplEnabled()) {
      return computeTemplateVarDiagnostics(text, envMap, globalsMap);
    }
    return [];
  });

  const decorationsList = computed((): EditorDecoration[] => {
    if (!tplEnabled() || largeProfile().isLargeDiagnostics) return [];
    const text = props.readOnly ? (props.value ?? "") : debouncedValue();
    return computeTemplateDecorations(text, getEnvMap(), getGlobalsMap());
  });

  const firstErrorDiag = () => diagnosticsList().find((d) => d.severity === "error") ?? null;
  const warningCount = () => diagnosticsList().filter((d) => d.severity === "warning").length;

  const openFindBar = async (withReplace: boolean) => {
    if (props.externalSearch !== undefined) return;
    findOpen.set(true);
    if (withReplace && !props.readOnly) replaceOpen.set(true);
    if (editorRef) {
      try {
        const sel = (await editorRef.selectedText()).trim();
        if (sel && !sel.includes("\n") && sel.length <= 80) {
          findQuery.set(sel);
          debouncedFindQuery.set(sel);
        }
      } catch {
        // Ignore
      }
    }
  };

  const formatCode = () => {
    if (props.readOnly || !props.onChange) return;
    const text = props.value ?? "";
    if (!text.trim()) return;
    if (isJson()) {
      const res = formatJsonWithTemplates(text);
      if (res.ok) {
        props.onChange({ value: res.formatted });
      } else {
        pushToast({ title: "JSON 格式化失败", description: res.error, tone: "warning" });
      }
      return;
    }
    if (isJs()) {
      props.onChange({ value: formatJsScript(text) });
    }
  };

  const bindFocusedShortcuts = () => {
    unbindFocusKeys?.();
    unbindFocusKeys = keymap.bind(
      {
        "mod+f": () => {
          void openFindBar(false);
        },
        "mod+alt+f": () => {
          if (!props.readOnly) void openFindBar(true);
        },
        "alt+shift+f": () => {
          formatCode();
        },
      },
      { overFocused: true },
    );
  };

  const clearFocusedShortcuts = () => {
    unbindFocusKeys?.();
    unbindFocusKeys = null;
  };

  const handleContextMenu = (ev: EditorContextMenuEvent) => {
    if (!desktopAvailable || !editorRef) return;
    const ref = editorRef;
    const canFormat = !props.readOnly && (isJson() || isJs());
    const items: Array<MenuItem | false | null | undefined> = [
      !props.readOnly && { label: "剪切", shortcut: "mod+x", onSelect: () => ref.run("cut") },
      { label: "复制", shortcut: "mod+c", onSelect: () => ref.run("copy") },
      !props.readOnly && { label: "粘贴", shortcut: "mod+v", onSelect: () => ref.run("paste") },
      { label: "全选", shortcut: "mod+a", onSelect: () => ref.run("selectAll") },
      { type: "separator" },
      canFormat && { label: "格式化代码", shortcut: "alt+shift+f", onSelect: formatCode },
      props.externalSearch === undefined && {
        label: "查找…",
        shortcut: "mod+f",
        onSelect: () => void openFindBar(false),
      },
      !props.readOnly &&
        props.externalSearch === undefined && {
          label: "查找与替换…",
          shortcut: "mod+alt+f",
          onSelect: () => void openFindBar(true),
        },
      { type: "separator" },
      { label: "全部折叠", onSelect: () => ref.run("foldAll") },
      { label: "全部展开", onSelect: () => ref.run("unfoldAll") },
    ];
    void Menu.popup(items, { x: ev.x, y: ev.y });
  };

  const handleHover = (ev: EditorHoverEvent) => {
    const seq = ++hoverSeq;
    const card = resolveEditorHoverCard({
      text: props.value ?? "",
      offset: ev.offset,
      wordRange: ev.range,
      diagnostics: ev.diagnostics,
      envMap: getEnvMap(),
      globalsMap: getGlobalsMap(),
      secretKeys: getSecretVarKeySet(),
    });
    if (!card || !editorRef) {
      hoverCard.set(null);
      hoverPos.set(null);
      return;
    }
    void editorRef
      .rangeBounds(card.range)
      .then((boxes) => {
        if (seq !== hoverSeq) return;
        const first = boxes[0];
        if (!first) {
          hoverCard.set(null);
          hoverPos.set(null);
          return;
        }
        const x = Math.max(8, Math.min(340, Math.round(first.bounds.origin.x)));
        const y = Math.max(6, Math.round(first.bounds.origin.y + first.bounds.size.height + 6));
        hoverCard.set(card);
        hoverPos.set({ x, y });
      })
      .catch(() => {
        if (seq === hoverSeq) {
          hoverCard.set(null);
          hoverPos.set(null);
        }
      });
  };

  const jumpToDiagnostic = (diag: EditorDiagnostic) => {
    if (!editorRef) return;
    editorRef.focus();
    editorRef.goToLine(diag.range.start.line);
    editorRef.setSelections([{ anchor: diag.range.start, head: diag.range.end }]);
  };

  return (
    <View
      testID={props.testID}
      class={`flex-1 min-h-0 flex-col rounded-[8px] border ${borderCls} bg-[#F8F8FA] dark:bg-[#141416] overflow-hidden relative ${props.class ?? ""}`}
    >
      {/* Inline Find & Replace Strip (Ctrl+F / Ctrl+H) */}
      {findOpen() && props.externalSearch === undefined && (
        <View class={`px-2 py-1 border-b ${borderCls} bg-black/[0.025] dark:bg-white/[0.03] flex-col gap-1 shrink-0`}>
          <View class="flex-row items-center gap-1">
            <UiInput
              compact
              clearable
              code
              class="flex-1 min-w-0"
              icon="search"
              value={findQuery()}
              placeholder="查找内容…"
              accessibilityLabel="编辑器查找输入框"
              onChange={setFindQueryInput}
            />
            <Text class="text-[10.5px] text-[#6E6E73] dark:text-[#98989D] px-1 shrink-0" style={TABULAR_NUMS_STYLE}>
              {searchResult().count > 0
                ? `${searchResult().current !== null && searchResult().current !== undefined ? searchResult().current! + 1 : 0}/${searchResult().count}`
                : "0"}
            </Text>
            <UiToolbarIconButton
              icon="code"
              active={regexMode()}
              accessibilityLabel="切换正则查找"
              tooltip="正则表达式"
              onPress={() => regexMode.update((v) => !v)}
            />
            <View
              role="button"
              accessible
              accessibilityLabel="区分大小写"
              onPress={() => caseSensitive.update((v) => !v)}
              class={`h-[22px] px-1.5 rounded-[5px] items-center justify-center ${
                caseSensitive()
                  ? "bg-[#007AFF]/15 text-[#007AFF] dark:bg-[#0A84FF]/25 dark:text-[#64D2FF]"
                  : "hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
              }`}
            >
              <Text class="text-[10.5px] font-semibold text-[#515156] dark:text-[#AEAEB2]">Aa</Text>
            </View>
            <UiToolbarIconButton
              icon="chevronUp"
              disabled={searchResult().count === 0}
              accessibilityLabel="上一个匹配"
              tooltip="上一个"
              onPress={() => editorRef?.run("findPrevious")}
            />
            <UiToolbarIconButton
              icon="chevronDown"
              disabled={searchResult().count === 0}
              accessibilityLabel="下一个匹配"
              tooltip="下一个"
              onPress={() => editorRef?.run("findNext")}
            />
            {!props.readOnly && (
              <UiToolbarIconButton
                icon="edit"
                active={replaceOpen()}
                accessibilityLabel="展开或收起替换"
                tooltip="查找替换"
                onPress={() => replaceOpen.update((v) => !v)}
              />
            )}
            <UiToolbarIconButton
              icon="x"
              accessibilityLabel="关闭编辑器查找"
              tooltip="关闭"
              onPress={() => {
                findOpen.set(false);
                replaceOpen.set(false);
              }}
            />
          </View>

          {replaceOpen() && !props.readOnly && (
            <View class="flex-row items-center gap-1">
              <UiInput
                compact
                code
                class="flex-1 min-w-0"
                value={replaceQuery()}
                placeholder="替换为…"
                accessibilityLabel="编辑器替换输入框"
                onChange={(v) => replaceQuery.set(v)}
              />
              <UiButton
                size="xs"
                variant="secondary"
                label="替换"
                disabled={searchResult().count === 0}
                accessibilityLabel="替换当前匹配"
                onPress={() => editorRef?.replace(replaceQuery())}
              />
              <UiButton
                size="xs"
                variant="secondary"
                label="全部替换"
                disabled={searchResult().count === 0}
                accessibilityLabel="替换全部匹配"
                onPress={() => {
                  if (editorRef) void editorRef.replaceAll(replaceQuery());
                }}
              />
            </View>
          )}
        </View>
      )}

      {/* Native Virtualized GPUI Code Editor */}
      <View class="flex-1 min-h-0 flex-col relative">
        <AppleCodeEditor
          ref={(r) => {
            editorRef = r;
            props.ref?.(r);
          }}
          value={props.value}
          language={largeProfile().isLargeHighlight ? "text" : props.language}
          readOnly={props.readOnly}
          softWrap={largeProfile().hasUltraLongLine ? false : props.softWrap}
          folding={!largeProfile().isLargeHighlight}
          indentGuides={!largeProfile().isLargeHighlight}
          autoClose={!largeProfile().isLargeDiagnostics}
          autoIndent={!largeProfile().isLargeDiagnostics}
          placeholder={props.placeholder}
          accessibilityLabel={props.accessibilityLabel}
          class="border-0 rounded-none"
          search={effectiveSearch()}
          diagnostics={diagnosticsList()}
          decorations={decorationsList()}
          completion={!props.readOnly && !largeProfile().isLargeDiagnostics && (isJs() || tplEnabled())}
          completionTriggerCharacters={[".", "{", "$", '"']}
          onCompletionRequest={(req) => {
            if (!editorRef || largeProfile().isLargeDiagnostics) return;
            const items = buildEditorCompletions({
              text: props.value ?? "",
              request: req,
              language: lang(),
              scriptScope: props.scriptScope,
              enableTemplateVars: props.enableTemplateVars,
              envMap: getEnvMap(),
              globalsMap: getGlobalsMap(),
              secretKeys: getSecretVarKeySet(),
            });
            editorRef.presentCompletions(req.id, items, false);
          }}
          onChange={props.onChange}
          onFocus={bindFocusedShortcuts}
          onBlur={clearFocusedShortcuts}
          onSearchChange={({ result }) => {
            searchResult.set(result);
            props.onExternalSearchChange?.(result);
          }}
          onFindWithSelection={({ query }) => {
            if (props.externalSearch === undefined && query) {
              findQuery.set(query);
              debouncedFindQuery.set(query);
              findOpen.set(true);
            }
          }}
          onContextMenu={handleContextMenu}
          onHover={handleHover}
          onHoverEnd={() => {
            hoverSeq += 1;
            hoverCard.set(null);
            hoverPos.set(null);
          }}
        />

        {/* Floating Hover Card (Env value preview / Diagnostic / QuickJS API Docs) */}
        {(() => {
          const card = hoverCard();
          const pos = hoverPos();
          if (!card || !pos) return null;
          const badgeColor =
            card.badgeTone === "destructive"
              ? "text-[#FF3B30] dark:text-[#FF453A] bg-[#FF3B30]/12"
              : card.badgeTone === "warning"
                ? "text-[#C96400] dark:text-[#FF9F0A] bg-[#FF9500]/14"
                : card.badgeTone === "success"
                  ? "text-[#248A3D] dark:text-[#30D158] bg-[#34C759]/14"
                  : card.badgeTone === "primary"
                    ? "text-[#007AFF] dark:text-[#64D2FF] bg-[#007AFF]/12"
                    : "text-[#515156] dark:text-[#AEAEB2] bg-black/[0.06] dark:bg-white/[0.09]";

          return (
            <View
              style={{ left: pos.x, top: pos.y }}
              class="pointer-events-none absolute z-30 max-w-[340px] rounded-[9px] border border-black/[0.10] dark:border-white/[0.14] bg-white dark:bg-[#242427] shadow-[0_10px_28px_rgba(0,0,0,0.22)] p-2.5 flex-col gap-1"
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[11px] font-mono font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                  {card.title}
                </Text>
                <Text class={`px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-semibold shrink-0 ${badgeColor}`}>
                  {card.badge}
                </Text>
              </View>
              {Boolean(card.value) && (
                <Text class="text-[11px] font-mono text-[#007AFF] dark:text-[#64D2FF] bg-black/[0.03] dark:bg-white/[0.05] px-1.5 py-1 rounded-[5px]">
                  {card.value}
                </Text>
              )}
              <Text class="text-[11px] leading-[15px] text-[#515156] dark:text-[#AEAEB2]">
                {card.description}
              </Text>
            </View>
          );
        })()}
      </View>

      {/* Compact Live Diagnostic & Action Strip */}
      {props.showStatusBar && !props.readOnly && (
        <View class={`h-[24px] px-2.5 border-t ${borderCls} bg-black/[0.02] dark:bg-white/[0.025] flex-row items-center justify-between gap-2 shrink-0 overflow-hidden`}>
          {(() => {
            const prof = largeProfile();
            if (prof.isLargeDiagnostics) {
              return (
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                  <Icon name="zap" size={11} color={dark() ? "#64D2FF" : "#007AFF"} />
                  <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D] truncate min-w-0 flex-1" style={TABULAR_NUMS_STYLE}>
                    大文本模式 ({Math.round(prof.length / 1024)} KB) · 已关闭实时校验
                  </Text>
                </View>
              );
            }
            const err = firstErrorDiag();
            const warnN = warningCount();
            if (err) {
              return (
                <View
                  role="button"
                  accessible
                  accessibilityLabel={`语法错误第 ${err.range.start.line + 1} 行`}
                  onPress={() => jumpToDiagnostic(err)}
                  class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden"
                >
                  <Icon name="shieldAlert" size={11} color={dark() ? "#FF453A" : "#FF3B30"} />
                  <Text class="text-[10.5px] text-[#FF3B30] dark:text-[#FF453A] font-medium truncate min-w-0 flex-1">
                    第 {err.range.start.line + 1} 行: {err.message}
                  </Text>
                </View>
              );
            }
            if (warnN > 0) {
              return (
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                  <Icon name="info" size={11} color={dark() ? "#FF9F0A" : "#C96400"} />
                  <Text class="text-[10.5px] text-[#C96400] dark:text-[#FF9F0A] truncate min-w-0 flex-1">
                    {warnN} 个未定义变量（发包保留原文）
                  </Text>
                </View>
              );
            }
            return (
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                <Icon name="check" size={11} color={dark() ? "#30D158" : "#248A3D"} />
                <Text class="text-[10.5px] text-[#5C5C62] dark:text-[#98989D] truncate min-w-0 flex-1">
                  {isJs()
                    ? "QuickJS 语法正常 · 智能补全"
                    : isJson()
                      ? "JSON 语法正常 · 注释/变量就绪"
                      : "模板就绪 · 输入 {{ 补全变量"}
                </Text>
              </View>
            );
          })()}

          <View class="flex-row items-center gap-1 shrink-0">
            {props.externalSearch === undefined && (
              <View
                role="button"
                accessible
                accessibilityLabel="打开编辑器查找"
                onPress={() => void openFindBar(false)}
                class="px-1.5 py-0.5 rounded-[4px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
              >
                <Text class="text-[10px] text-[#5C5C62] dark:text-[#98989D]">查找 Ctrl+F</Text>
              </View>
            )}
            {(isJson() || isJs()) && (
              <View
                role="button"
                accessible
                accessibilityLabel="格式化编辑器代码"
                onPress={formatCode}
                class="px-1.5 py-0.5 rounded-[4px] hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
              >
                <Text class="text-[10px] font-medium text-[#007AFF] dark:text-[#64D2FF]">格式化</Text>
              </View>
            )}
          </View>
        </View>
      )}
    </View>
  );
}
