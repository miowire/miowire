import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import {
  AppleSegmented,
  AppleSelect,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiCheckbox,
  UiDialog,
  UiInput,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
} from "../ui";
import { ApiCodeEditor } from "./ApiCodeEditor";
import { GridCellInput } from "./ApiKvGrid";
import { t } from "../i18n";
import {
  activeApiTab,
  activeEnvironment,
  apiActiveEnvId,
  apiAutoCookies,
  apiCodeGenDialogOpen,
  apiCodeGenLang,
  apiCommandPaletteOpen,
  apiCookies,
  apiDiffDialogOpen,
  apiDiffLeftId,
  apiDiffRightId,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiEnvSelectedId,
  apiEnvironments,
  apiFolderScriptDialogOpen,
  apiFolderScriptPhase,
  apiFolderScriptTargetId,
  apiFolders,
  apiGlobalVars,
  apiImportDialogMode,
  apiImportDialogOpen,
  apiImportInputText,
  apiPendingCloseTabIds,
  apiProdBypassSession,
  apiProdConfirmOpen,
  apiRuntimeVars,
  apiSaveAsNew,
  apiSaveDialogOpen,
  apiSaveDraftName,
  apiSaveNewFolderName,
  apiSaveTargetFolderId,
  apiSavedRequests,
  apiTabs,
  apiUnsavedCloseConfirmOpen,
  clearAllApiCookies,
  clearAllRuntimeVars,
  closeApiTabsImmediate,
  confirmSaveActiveTabDialog,
  countFolderRequestsRecursive,
  createApiEnvironment,
  createApiFolder,
  createNewApiTab,
  deleteApiCookie,
  deleteApiEnvironment,
  deleteRuntimeVar,
  getEnvMap,
  getFolderBreadcrumbPath,
  getGlobalsMap,
  importIntoApiLab,
  importPostmanEnvironmentIntoStore,
  isApiTabUnsavedDirty,
  openApiImportDialog,
  openSavedRequestInTab,
  saveTabToCollection,
  sendActiveApiRequest,
  setActiveApiEnv,
  updateApiUiPrefs,
  updateApiFolderScripts,
  updateEnvironmentMeta,
  updateEnvironmentVariables,
} from "../store/apiStore";
import {
  apiMethodColor,
  generateCodeSnippet,
  importOpenApiOrPostmanJson,
  looksLikeCurlCommand,
  nextApiId,
  parseCurlCommand,
} from "../store/apiParsers";
import { buildResponseLineDiff, envColorHex } from "../store/apiJsonTools";
import { pushToast } from "../store/miowireStore";
import type { ApiCollectionFolder, ApiEnvColor, ApiEnvVarRow } from "../types/api";

const newEnvNameInput = signal<string>("");
const importInlineError = signal<string | null>(null);
const paletteQuery = signal<string>("");

const ENV_COLOR_OPTIONS: Array<{ id: ApiEnvColor; label: string }> = [
  { id: "green", label: "绿" },
  { id: "blue", label: "蓝" },
  { id: "orange", label: "橙" },
  { id: "red", label: "红" },
  { id: "purple", label: "紫" },
  { id: "cyan", label: "青" },
];

export function ApiImportDialog() {
  const dark = () => isDark();
  const debouncedImportText = signal<string>(apiImportInputText());
  let importPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleImportPreview = (next: string, immediate = false) => {
    if (importPreviewTimer !== null) {
      clearTimeout(importPreviewTimer);
      importPreviewTimer = null;
    }
    if (immediate || !next.trim()) {
      debouncedImportText.set(next);
      return;
    }
    importPreviewTimer = setTimeout(() => {
      importPreviewTimer = null;
      debouncedImportText.set(next);
    }, 180);
  };

  const livePreviewLabel = computed(() => {
    if (!apiImportDialogOpen()) return null;
    const raw = debouncedImportText().trim();
    if (!raw) return null;
    if (looksLikeCurlCommand(raw)) {
      const p = parseCurlCommand(raw);
      return p ? `cURL · ${p.method} ${p.url}` : "无法识别完整 URL";
    }
    if (raw.length > 256 * 1024) {
      return `大体积导入内容 (${Math.round(raw.length / 1024)} KB) · 点击确认导入解析`;
    }
    const oa = importOpenApiOrPostmanJson(raw);
    return oa ? oa.summaryLabel : null;
  });

  return (
    <UiDialog
      open={apiImportDialogOpen()}
      onOpenChange={(open) => {
        importInlineError.set(null);
        apiImportDialogOpen.set(open);
      }}
      title={t("apiImportTitle")}
      widthClass="w-[680px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <AppleSegmented<"curl" | "openapi" | "postman">
            size="sm"
            class="w-[330px] shrink-0"
            value={apiImportDialogMode()}
            options={[
              { value: "curl", label: "cURL 命令" },
              { value: "openapi", label: "OpenAPI 3.x" },
              { value: "postman", label: "Postman JSON" },
            ]}
            onChange={(m) => {
              importInlineError.set(null);
              apiImportDialogMode.set(m);
            }}
          />

          <UiButton
            size="sm"
            variant="secondary"
            icon="copy"
            label="从剪贴板粘贴"
            accessibilityLabel="从剪贴板粘贴导入内容"
            class="shrink-0"
            onPress={async () => {
              const clip = (await Clipboard.readText()) ?? "";
              if (!clip.trim()) {
                pushToast({ title: "剪贴板为空", tone: "info" });
                return;
              }
              apiImportInputText.set(clip);
              scheduleImportPreview(clip, true);
              importInlineError.set(null);
            }}
          />
        </View>

        {Boolean(livePreviewLabel()) && (
          <View class="flex-row items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-[#007AFF]/8 dark:bg-[#0A84FF]/14 border border-[#007AFF]/20 min-w-0">
            <Icon name="check" size={11.5} color={isDark() ? "#64D2FF" : "#007AFF"} />
            <Text class="text-[11.5px] font-medium text-[#007AFF] dark:text-[#64D2FF] truncate flex-1 min-w-0">
              {livePreviewLabel()}
            </Text>
          </View>
        )}

        <View class="h-[260px] flex-col">
          <ApiCodeEditor
            value={apiImportInputText()}
            language={apiImportDialogMode() === "curl" ? "bash" : "json"}
            softWrap
            placeholder={
              apiImportDialogMode() === "curl"
                ? `curl -X POST "https://api.example.com/v1/login" -H "Content-Type: application/json" -d '{"user":"alice"}'`
                : `{\n  "openapi": "3.0.1",\n  "info": { "title": "My Service" },\n  "paths": { ... }\n}`
            }
            onChange={({ value }) => {
              apiImportInputText.set(value);
              scheduleImportPreview(value, false);
              importInlineError.set(null);
            }}
            accessibilityLabel="导入接口内容输入框"
          />
        </View>

        {Boolean(importInlineError()) && (
          <View class="rounded-[8px] px-2.5 py-1.5 bg-[#FF3B30]/10 border border-[#FF3B30]/25">
            <Text class="text-[11.5px] text-[#FF3B30] dark:text-[#FF453A]">
              {importInlineError()}
            </Text>
          </View>
        )}

        <View class="flex-row items-center justify-between gap-2 pt-1">
          <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">
            提示：也可直接把 cURL 命令粘贴到请求 URL 栏中自动识别。
          </Text>
          <View class="flex-row items-center gap-2 shrink-0">
            <UiButton
              size="sm"
              variant="secondary"
              label="取消"
              onPress={() => apiImportDialogOpen.set(false)}
            />
            <UiButton
              size="sm"
              variant="primary"
              icon="check"
              label="确认导入"
              accessibilityLabel="确认导入接口"
              onPress={() => {
                const res = importIntoApiLab(apiImportInputText(), apiImportDialogMode());
                if (!res.ok) {
                  importInlineError.set(res.message);
                }
              }}
            />
          </View>
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiEnvAndCookieDialog() {
  const dark = () => isDark();
  const revealedRuntime = signal<Set<string>>(new Set());

  const currentVarRows = (): ApiEnvVarRow[] => {
    const sel = apiEnvSelectedId();
    if (sel === "__globals__") return apiGlobalVars();
    return apiEnvironments().find((e) => e.id === sel)?.variables ?? [];
  };

  const commitRows = (rows: ApiEnvVarRow[]) => {
    updateEnvironmentVariables(apiEnvSelectedId(), rows);
  };

  const selectedEnvObj = () =>
    apiEnvSelectedId() === "__globals__"
      ? null
      : apiEnvironments().find((e) => e.id === apiEnvSelectedId()) ?? null;

  const matrixKeyList = (): string[] => {
    const seen = new Set<string>();
    for (const v of apiGlobalVars()) {
      if (v.key.trim()) seen.add(v.key.trim());
    }
    for (const env of apiEnvironments()) {
      for (const v of env.variables) {
        if (v.key.trim()) seen.add(v.key.trim());
      }
    }
    return Array.from(seen);
  };

  return (
    <UiDialog
      open={apiEnvDialogOpen()}
      onOpenChange={(open) => apiEnvDialogOpen.set(open)}
      title={t("apiEnvDialogTitle")}
      widthClass="w-[860px] max-w-[94%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <AppleSegmented<"env" | "matrix" | "runtime" | "cookies">
            size="sm"
            class="w-[460px] max-w-full"
            value={apiEnvDialogSection()}
            options={[
              { value: "env", label: "环境变量 (Env)" },
              { value: "matrix", label: "矩阵对比" },
              { value: "runtime", label: `运行时 (${apiRuntimeVars().length})` },
              { value: "cookies", label: `Cookie (${apiCookies().length})` },
            ]}
            onChange={(sec) => apiEnvDialogSection.set(sec)}
          />

          {apiEnvDialogSection() === "cookies" ? (
            <View class="flex-row items-center gap-3 shrink-0">
              <View class="flex-row items-center gap-1.5">
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D]">
                  自动携带与保存 Set-Cookie
                </Text>
                <UiSwitch
                  checked={apiAutoCookies()}
                  accessibilityLabel="自动管理 API Cookie"
                  onChange={(v) => updateApiUiPrefs({ autoCookies: v })}
                />
              </View>
              <UiButton
                size="sm"
                variant="destructive"
                icon="trash"
                label="清空 Cookie"
                disabled={apiCookies().length === 0}
                onPress={clearAllApiCookies}
              />
            </View>
          ) : apiEnvDialogSection() === "runtime" ? (
            <UiButton
              size="sm"
              variant="destructive"
              icon="trash"
              label="清空运行时变量"
              disabled={apiRuntimeVars().length === 0}
              onPress={clearAllRuntimeVars}
            />
          ) : apiEnvDialogSection() === "matrix" ? (
            <Text class="text-[11.5px] text-[#8E8E93]">
              对比全局与各环境的变量覆盖情况（琥珀色为未配置项）
            </Text>
          ) : (
            <View class="flex-row items-center gap-1.5 shrink-0">
              <UiButton
                size="sm"
                variant="secondary"
                icon="download"
                label="导入 Postman 环境"
                accessibilityLabel="从剪贴板导入 Postman 环境 JSON"
                onPress={async () => {
                  const clip = (await Clipboard.readText()) ?? "";
                  if (!clip.trim()) {
                    pushToast({ title: "请先复制 Postman Environment JSON 到剪贴板", tone: "info" });
                    return;
                  }
                  const res = importPostmanEnvironmentIntoStore(clip);
                  if (!res.ok) {
                    pushToast({ title: "导入失败", description: res.message, tone: "warning" });
                  }
                }}
              />
              <UiButton
                size="sm"
                variant="secondary"
                icon="plus"
                label="添加变量行"
                onPress={() => {
                  commitRows([
                    ...currentVarRows(),
                    { id: nextApiId("var"), enabled: true, key: "", value: "", secret: false },
                  ]);
                }}
              />
            </View>
          )}
        </View>

        {apiEnvDialogSection() === "env" ? (
          <View class="h-[360px] flex-row gap-3 min-h-0">
            {/* Left: Globals + Named Environments */}
            <View class="w-[220px] shrink-0 flex-col rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-2 gap-1.5">
              <View
                role="button"
                accessible
                accessibilityLabel="全局变量 Globals"
                onPress={() => apiEnvSelectedId.set("__globals__")}
                class={`px-2.5 py-2 rounded-[8px] flex-row items-center justify-between ${
                  apiEnvSelectedId() === "__globals__"
                    ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                    : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                }`}
              >
                <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  全局变量 (Globals)
                </Text>
                <UiBadge label={String(apiGlobalVars().length)} tone="neutral" />
              </View>

              <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.08]" />

              <Scroll class="flex-1 min-h-0" contentClass="flex-col gap-1">
                {apiEnvironments().map((env) => {
                  const selected = () => apiEnvSelectedId() === env.id;
                  const isActive = () => apiActiveEnvId() === env.id;
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={`编辑环境 ${env.name}`}
                      onPress={() => apiEnvSelectedId.set(env.id)}
                      class={`px-2.5 py-1.5 rounded-[8px] flex-row items-center justify-between gap-1 ${
                        selected()
                          ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                          : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <View
                          class="w-[7px] h-[7px] rounded-full shrink-0"
                          style={{
                            backgroundColor: envColorHex(
                              env.color ?? (env.isProduction ? "red" : "green"),
                              dark(),
                            ),
                          }}
                        />
                        <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {env.name}
                        </Text>
                        {env.isProduction && <UiBadge label="PROD" tone="destructive" />}
                        {isActive() && !env.isProduction && (
                          <Icon name="check" size={11} color={dark() ? "#30D158" : "#248A3D"} />
                        )}
                      </View>
                      <UiToolbarIconButton
                        icon="trash"
                        accessibilityLabel={`删除环境 ${env.name}`}
                        tooltip="删除环境"
                        onPress={() => deleteApiEnvironment(env.id)}
                      />
                    </View>
                  );
                })}
              </Scroll>

              <View class="pt-1 border-t border-black/[0.06] dark:border-white/[0.08] flex-row items-center gap-1">
                <UiInput
                  compact
                  class="flex-1 min-w-0"
                  value={newEnvNameInput()}
                  placeholder="新环境名称…"
                  onChange={(v) => newEnvNameInput.set(v)}
                />
                <UiToolbarIconButton
                  icon="plus"
                  tone="accent"
                  accessibilityLabel="创建新环境"
                  tooltip="新建环境"
                  onPress={() => {
                    createApiEnvironment(newEnvNameInput().trim() || "新环境");
                    newEnvNameInput.set("");
                  }}
                />
              </View>
            </View>

            {/* Right: Env Color / Prod Guard + Variable Key-Value Table */}
            <View class="flex-1 min-w-0 flex-col rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
              <View class="h-[36px] px-3 bg-black/[0.03] dark:bg-white/[0.04] border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  {apiEnvSelectedId() === "__globals__"
                    ? "全局变量（所有环境共享，同名时由当前环境覆盖）"
                    : selectedEnvObj()?.name ?? ""}
                </Text>
                {selectedEnvObj() && (
                  <View class="flex-row items-center gap-2 shrink-0">
                    {/* Color Dot Picker */}
                    <View class="flex-row items-center gap-1">
                      {ENV_COLOR_OPTIONS.map((c) => {
                        const activeColor =
                          (selectedEnvObj()!.color ??
                            (selectedEnvObj()!.isProduction ? "red" : "green")) === c.id;
                        return (
                          <View
                            role="button"
                            accessible
                            accessibilityLabel={`环境颜色 ${c.label}`}
                            onPress={() =>
                              updateEnvironmentMeta(selectedEnvObj()!.id, { color: c.id })
                            }
                            class={`w-[16px] h-[16px] rounded-full items-center justify-center ${
                              activeColor ? "border border-[#1D1D1F] dark:border-white" : ""
                            }`}
                          >
                            <View
                              class="w-[10px] h-[10px] rounded-full"
                              style={{ backgroundColor: envColorHex(c.id, dark()) }}
                            />
                          </View>
                        );
                      })}
                    </View>

                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">生产保护</Text>
                      <UiSwitch
                        checked={Boolean(selectedEnvObj()!.isProduction)}
                        accessibilityLabel="标记为生产环境（修改类请求发包前确认）"
                        onChange={(isProduction) =>
                          updateEnvironmentMeta(selectedEnvObj()!.id, { isProduction })
                        }
                      />
                    </View>

                    <UiButton
                      size="sm"
                      variant={apiActiveEnvId() === apiEnvSelectedId() ? "secondary" : "primary"}
                      label={apiActiveEnvId() === apiEnvSelectedId() ? "使用中" : "设为当前"}
                      disabled={apiActiveEnvId() === apiEnvSelectedId()}
                      onPress={() => setActiveApiEnv(apiEnvSelectedId())}
                    />
                  </View>
                )}
              </View>

              <Scroll class="flex-1 min-h-0" contentClass="p-2 flex-col gap-1.5">
                {currentVarRows().length === 0 ? (
                  <View class="py-10 items-center justify-center">
                    <Text class="text-[12px] text-[#8E8E93]">暂无变量，点击右上角「添加变量行」新增。</Text>
                  </View>
                ) : (
                  currentVarRows().map((row, idx) => (
                    <View class="flex-row items-center gap-1.5">
                      <UiCheckbox
                        checked={row.enabled}
                        accessibilityLabel={`启用变量 ${row.key || idx}`}
                        onChange={(enabled) => {
                          const next = currentVarRows().map((r) =>
                            r.id === row.id ? { ...r, enabled } : r,
                          );
                          commitRows(next);
                        }}
                      />
                      <UiInput
                        compact
                        class="w-[160px] shrink-0"
                        value={row.key}
                        placeholder="变量名 (如 base_url)"
                        onChange={(key) => {
                          const next = currentVarRows().map((r) =>
                            r.id === row.id ? { ...r, key } : r,
                          );
                          commitRows(next);
                        }}
                      />
                      <UiInput
                        compact
                        class="flex-1 min-w-0"
                        value={row.value}
                        placeholder="变量值…"
                        onChange={(value) => {
                          const next = currentVarRows().map((r) =>
                            r.id === row.id ? { ...r, value } : r,
                          );
                          commitRows(next);
                        }}
                      />
                      <UiToolbarIconButton
                        icon={row.secret ? "lock" : "unlock"}
                        active={row.secret}
                        accessibilityLabel={`切换变量密文标记 ${row.key || idx}`}
                        tooltip={row.secret ? "密文（预览及 AI 脱敏遮罩）" : "普通文本"}
                        onPress={() => {
                          const next = currentVarRows().map((r) =>
                            r.id === row.id ? { ...r, secret: !r.secret } : r,
                          );
                          commitRows(next);
                        }}
                      />
                      <UiToolbarIconButton
                        icon="trash"
                        accessibilityLabel={`删除变量 ${row.key || idx}`}
                        tooltip="删除"
                        onPress={() => {
                          commitRows(currentVarRows().filter((r) => r.id !== row.id));
                        }}
                      />
                    </View>
                  ))
                )}
              </Scroll>
            </View>
          </View>
        ) : apiEnvDialogSection() === "matrix" ? (
          <View class="h-[360px] rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden flex-col">
            <View class="h-[30px] px-3 bg-black/[0.03] dark:bg-white/[0.04] border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center gap-2 shrink-0">
              <Text class="w-[150px] text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D] shrink-0">
                变量名
              </Text>
              <Text class="flex-1 min-w-0 text-[11px] font-semibold text-[#5C5C62] dark:text-[#98989D]">
                全局 (Globals)
              </Text>
              {apiEnvironments().map((env) => (
                <View class="flex-1 min-w-0 flex-row items-center gap-1">
                  <View
                    class="w-[6px] h-[6px] rounded-full shrink-0"
                    style={{ backgroundColor: envColorHex(env.color, dark()) }}
                  />
                  <Text class="text-[11px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                    {env.name}
                  </Text>
                </View>
              ))}
            </View>
            <Scroll class="flex-1 min-h-0" contentClass="flex-col">
              {matrixKeyList().map((keyName, idx) => {
                const gRow = apiGlobalVars().find((v) => v.key.trim() === keyName);
                return (
                  <View
                    class={`px-3 py-2 flex-row items-center gap-2 border-b border-black/[0.04] dark:border-white/[0.05] ${
                      idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                    }`}
                  >
                    <Text class="w-[150px] text-[11.5px] font-mono font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate shrink-0">
                      {keyName}
                    </Text>
                    <Text class="flex-1 min-w-0 text-[11.5px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate">
                      {gRow ? (gRow.secret ? "••••••" : gRow.value || "(空)") : "—"}
                    </Text>
                    {apiEnvironments().map((env) => {
                      const eRow = env.variables.find((v) => v.key.trim() === keyName);
                      const hasVal = Boolean(eRow && eRow.enabled && eRow.value.trim() !== "");
                      const inheritsGlobal = !eRow && Boolean(gRow && gRow.enabled && gRow.value.trim() !== "");
                      return (
                        <View class="flex-1 min-w-0">
                          {eRow ? (
                            <Text
                              class={`text-[11.5px] font-mono truncate ${
                                hasVal
                                  ? "text-[#1D1D1F] dark:text-[#F5F5F7]"
                                  : "text-[#C96400] dark:text-[#FF9F0A]"
                              }`}
                            >
                              {!hasVal ? (eRow.enabled ? "未填写" : "已禁用") : eRow.secret ? "••••••" : eRow.value}
                            </Text>
                          ) : inheritsGlobal ? (
                            <Text class="text-[11px] text-[#8E8E93] truncate">
                              继承全局
                            </Text>
                          ) : (
                            <Text class="text-[11px] font-medium text-[#C96400] dark:text-[#FF9F0A] truncate">
                              未覆盖
                            </Text>
                          )}
                        </View>
                      );
                    })}
                  </View>
                );
              })}
            </Scroll>
          </View>
        ) : apiEnvDialogSection() === "runtime" ? (
          <View class="h-[360px] rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden flex-col">
            {apiRuntimeVars().length === 0 ? (
              <View class="flex-1 items-center justify-center p-6">
                <Text class="text-[12px] text-[#8E8E93]">
                  暂无会话级运行时变量；通过断言提取或脚本 ctx.env.set 写入的值会存放在这里，避免污染静态环境配置。
                </Text>
              </View>
            ) : (
              <Scroll class="flex-1 min-h-0" contentClass="flex-col">
                {apiRuntimeVars().map((rt, idx) => {
                  const shown = revealedRuntime().has(rt.key);
                  return (
                    <View
                      class={`px-3 py-2 flex-row items-center justify-between gap-2 border-b border-black/[0.04] dark:border-white/[0.05] ${
                        idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                      }`}
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <Text class="w-[150px] text-[12px] font-mono font-semibold text-[#007AFF] dark:text-[#64D2FF] truncate shrink-0">
                          {rt.key}
                        </Text>
                        <Text class="flex-1 min-w-0 text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {rt.secret && !shown ? "••••••" : rt.value}
                        </Text>
                        {rt.sourceLabel && <UiBadge label={rt.sourceLabel} tone="neutral" />}
                      </View>
                      <View class="flex-row items-center gap-1 shrink-0">
                        {rt.secret && (
                          <UiToolbarIconButton
                            icon={shown ? "unlock" : "lock"}
                            accessibilityLabel={shown ? "隐藏敏感值" : "显示敏感值"}
                            tooltip={shown ? "隐藏" : "显示"}
                            onPress={() => {
                              const next = new Set(revealedRuntime());
                              if (next.has(rt.key)) next.delete(rt.key);
                              else next.add(rt.key);
                              revealedRuntime.set(next);
                            }}
                          />
                        )}
                        <UiToolbarIconButton
                          icon="trash"
                          accessibilityLabel={`删除运行时变量 ${rt.key}`}
                          tooltip="删除"
                          onPress={() => deleteRuntimeVar(rt.key)}
                        />
                      </View>
                    </View>
                  );
                })}
              </Scroll>
            )}
          </View>
        ) : (
          <View class="h-[360px] rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
            {apiCookies().length === 0 ? (
              <View class="flex-1 items-center justify-center p-6">
                <Text class="text-[12px] text-[#8E8E93]">
                  暂无存储的 Cookie；服务端返回 Set-Cookie 时将自动记录到这里。
                </Text>
              </View>
            ) : (
              <Scroll class="flex-1 min-h-0" contentClass="flex-col">
                {apiCookies().map((ck, idx) => (
                  <View
                    class={`px-3 py-2 flex-row items-center justify-between gap-2 border-b border-black/[0.04] dark:border-white/[0.05] ${
                      idx % 2 === 1 ? "bg-black/[0.015] dark:bg-white/[0.02]" : ""
                    }`}
                  >
                    <View class="min-w-0 flex-1 flex-row items-center gap-2">
                      <UiBadge label={ck.domain} tone="neutral" />
                      <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] shrink-0">
                        {ck.name}
                      </Text>
                      <Text class="text-[12px] font-mono text-[#5C5C62] dark:text-[#AEAEB2] truncate flex-1 min-w-0">
                        {ck.value}
                      </Text>
                      <Text class="text-[11px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                        {ck.path}
                      </Text>
                    </View>
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除 Cookie ${ck.name}`}
                      tooltip="删除"
                      onPress={() => deleteApiCookie(ck.id)}
                    />
                  </View>
                ))}
              </Scroll>
            )}
          </View>
        )}

        <View class="flex-row justify-end">
          <UiButton
            size="sm"
            variant="primary"
            label="完成"
            onPress={() => apiEnvDialogOpen.set(false)}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiCodeGenDialog() {
  const snippet = computed(() => {
    if (!apiCodeGenDialogOpen()) return "";
    const draft = activeApiTab().draft;
    if (draft.body.rawText.length > 256 * 1024) {
      const trimmedDraft = {
        ...draft,
        body: {
          ...draft.body,
          rawText: `${draft.body.rawText.slice(0, 64 * 1024)}\n... (预览已截断，原正文 ${Math.round(draft.body.rawText.length / 1024)} KB；复制可导出完整代码)`,
        },
      };
      return generateCodeSnippet(trimmedDraft, getEnvMap(), getGlobalsMap(), apiCodeGenLang());
    }
    return generateCodeSnippet(draft, getEnvMap(), getGlobalsMap(), apiCodeGenLang());
  });

  return (
    <UiDialog
      open={apiCodeGenDialogOpen()}
      onOpenChange={(open) => apiCodeGenDialogOpen.set(open)}
      title={t("apiCodeGenTitle")}
      widthClass="w-[660px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <AppleSegmented<"curl" | "fetch" | "python" | "rust">
            size="sm"
            class="w-[360px]"
            value={apiCodeGenLang()}
            options={[
              { value: "curl", label: "cURL" },
              { value: "fetch", label: "JS Fetch" },
              { value: "python", label: "Python" },
              { value: "rust", label: "Rust" },
            ]}
            onChange={(lang) => apiCodeGenLang.set(lang)}
          />
          <UiButton
            size="sm"
            variant="primary"
            icon="copy"
            label="复制代码"
            onPress={async () => {
              const full =
                apiCodeGenDialogOpen()
                  ? generateCodeSnippet(activeApiTab().draft, getEnvMap(), getGlobalsMap(), apiCodeGenLang())
                  : snippet();
              await Clipboard.writeText(full);
              pushToast({ title: "已复制生成代码到剪贴板", tone: "success" });
            }}
          />
        </View>

        <View class="h-[260px] flex-col">
          <ApiCodeEditor
            value={snippet()}
            language={
              apiCodeGenLang() === "fetch"
                ? "javascript"
                : apiCodeGenLang() === "curl"
                  ? "bash"
                  : apiCodeGenLang()
            }
            readOnly
            softWrap
            accessibilityLabel="生成的请求代码"
          />
        </View>

        <View class="flex-row justify-end">
          <UiButton
            size="sm"
            variant="secondary"
            label="关闭"
            onPress={() => apiCodeGenDialogOpen.set(false)}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiSaveRequestDialog() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const saveTreeCreating = signal(false);
  const saveTreeCollapsed = signal<Set<string>>(new Set());

  interface SaveTreeFlatRow {
    folder: ApiCollectionFolder;
    depth: number;
    hasChildren: boolean;
    expanded: boolean;
    count: number;
  }

  const buildSaveTreeRows = (): SaveTreeFlatRow[] => {
    const folders = apiFolders();
    const reqs = apiSavedRequests();
    const folderMap = new Map(folders.map((f) => [f.id, f]));
    const collapsed = saveTreeCollapsed();
    const out: SaveTreeFlatRow[] = [];

    const visit = (folder: ApiCollectionFolder, depth: number) => {
      const children = folders.filter((c) => c.parentId === folder.id);
      const hasChildren = children.length > 0;
      const expanded = !collapsed.has(folder.id);
      out.push({
        folder,
        depth,
        hasChildren,
        expanded,
        count: countFolderRequestsRecursive(folder.id, folders, reqs),
      });
      if (expanded) {
        for (const child of children) {
          visit(child, depth + 1);
        }
      }
    };

    for (const f of folders) {
      if (!f.parentId || !folderMap.has(f.parentId)) {
        visit(f, 0);
      }
    }
    return out;
  };

  const commitInlineNewFolder = () => {
    const name = apiSaveNewFolderName().trim();
    if (!name) return;
    const parentId =
      apiSaveTargetFolderId() === "__root__" ? null : apiSaveTargetFolderId();
    const created = createApiFolder(name, parentId);
    if (parentId && saveTreeCollapsed().has(parentId)) {
      const next = new Set(saveTreeCollapsed());
      next.delete(parentId);
      saveTreeCollapsed.set(next);
    }
    apiSaveTargetFolderId.set(created.id);
    apiSaveNewFolderName.set("");
    saveTreeCreating.set(false);
  };

  const goToParentFolder = () => {
    const curId = apiSaveTargetFolderId();
    if (curId === "__root__") return;
    const cur = apiFolders().find((f) => f.id === curId);
    apiSaveTargetFolderId.set(cur?.parentId ?? "__root__");
  };

  const renderInlineCreator = (depth: number) => (
    <View
      style={{ paddingLeft: 10 + depth * 16 }}
      class="h-[30px] pr-2 flex-row items-center gap-1.5 bg-[#007AFF]/[0.06] dark:bg-[#0A84FF]/[0.10] border-b border-black/[0.04] dark:border-white/[0.05]"
    >
      <Icon name="folder" size={12.5} color={accent().icon} />
      <GridCellInput
        value={apiSaveNewFolderName()}
        placeholder="输入新目录名称…"
        accessibilityLabel="新建目录名称输入框"
        onChange={(v) => apiSaveNewFolderName.set(v)}
      />
      <UiToolbarIconButton
        icon="check"
        tone="accent"
        accessibilityLabel="确认新建目录"
        tooltip="确认新建"
        onPress={commitInlineNewFolder}
      />
      <UiToolbarIconButton
        icon="x"
        accessibilityLabel="取消新建目录"
        tooltip="取消"
        onPress={() => {
          apiSaveNewFolderName.set("");
          saveTreeCreating.set(false);
        }}
      />
    </View>
  );

  const selectedPathText = () => {
    const target = apiSaveTargetFolderId();
    if (target === "__root__") return "根目录";
    return getFolderBreadcrumbPath(target) || "根目录";
  };

  return (
    <UiDialog
      open={apiSaveDialogOpen()}
      onOpenChange={(open) => {
        if (!open) {
          apiSaveAsNew.set(false);
          saveTreeCreating.set(false);
          apiSaveNewFolderName.set("");
        }
        apiSaveDialogOpen.set(open);
      }}
      title={apiSaveAsNew() ? "另存为新接口" : t("apiSaveDialogTitle")}
      widthClass="w-[460px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-col gap-1">
          <View class="flex-row items-center gap-1">
            <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">名称</Text>
            <Text class="text-[12px] font-bold text-[#FF3B30] dark:text-[#FF453A]">*</Text>
          </View>
          <UiInput
            value={apiSaveDraftName()}
            accessibilityLabel="保存接口名称"
            placeholder="例如：POST 用户登录"
            onChange={(v) => apiSaveDraftName.set(v)}
          />
        </View>

        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2] shrink-0">
                保存至
              </Text>
              <Text class="text-[11px] font-medium text-[#8E8E93] truncate">
                · {selectedPathText()}
              </Text>
            </View>
            <View class="flex-row items-center gap-0.5 shrink-0">
              <UiToolbarIconButton
                icon="chevronLeft"
                disabled={apiSaveTargetFolderId() === "__root__"}
                accessibilityLabel="返回上级目录"
                tooltip="返回上级目录"
                onPress={goToParentFolder}
              />
              <UiToolbarIconButton
                icon="plus"
                active={saveTreeCreating()}
                accessibilityLabel="在此新建目录"
                tooltip="在当前选中目录下新建子目录"
                onPress={() => {
                  const next = !saveTreeCreating();
                  saveTreeCreating.set(next);
                  if (!next) apiSaveNewFolderName.set("");
                }}
              />
            </View>
          </View>

          {/* Reqable-style Interactive Directory Tree Picker */}
          <View class="h-[220px] rounded-[8px] border border-black/[0.10] dark:border-white/[0.12] bg-black/[0.015] dark:bg-[#1B1B1E] overflow-hidden flex-col">
            <Scroll class="flex-1 min-h-0" contentClass="flex-col py-1">
              {/* Root destination */}
              <View
                role="button"
                accessible
                accessibilityLabel="选择目录 根目录"
                onPress={() => apiSaveTargetFolderId.set("__root__")}
                class={`h-[30px] px-2.5 flex-row items-center justify-between gap-2 ${
                  apiSaveTargetFolderId() === "__root__"
                    ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                    : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                }`}
              >
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <Icon
                    name="layers"
                    size={12.5}
                    color={
                      apiSaveTargetFolderId() === "__root__"
                        ? accent().icon
                        : dark()
                          ? "#98989D"
                          : "#5C5C62"
                    }
                  />
                  <Text
                    class={`text-[12px] truncate ${
                      apiSaveTargetFolderId() === "__root__"
                        ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                        : "text-[#5C5C62] dark:text-[#AEAEB2]"
                    }`}
                  >
                    根目录（顶层未分组）
                  </Text>
                </View>
                {apiSaveTargetFolderId() === "__root__" && (
                  <Icon name="check" size={12} color={accent().icon} />
                )}
              </View>

              {saveTreeCreating() && apiSaveTargetFolderId() === "__root__" && renderInlineCreator(0)}

              {buildSaveTreeRows().map((row) => {
                const isSel = () => apiSaveTargetFolderId() === row.folder.id;
                return (
                  <View class="flex-col">
                    <View
                      style={{ paddingLeft: 10 + row.depth * 16 }}
                      class={`h-[30px] pr-2.5 flex-row items-center justify-between gap-1.5 ${
                        isSel()
                          ? "bg-[#007AFF]/14 dark:bg-[#0A84FF]/22"
                          : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <View class="flex-row items-center gap-1 min-w-0 flex-1">
                        {row.hasChildren ? (
                          <View
                            role="button"
                            accessible
                            accessibilityLabel={`切换保存目录展开 ${row.folder.name}`}
                            onPress={() => {
                              const next = new Set(saveTreeCollapsed());
                              if (next.has(row.folder.id)) next.delete(row.folder.id);
                              else next.add(row.folder.id);
                              saveTreeCollapsed.set(next);
                            }}
                            class="w-[16px] h-[16px] items-center justify-center rounded-[4px] hover:bg-black/[0.06] dark:hover:bg-white/[0.10] shrink-0"
                          >
                            <Icon
                              name={row.expanded ? "chevronDown" : "chevronRight"}
                              size={11}
                              color={dark() ? "#98989D" : "#5C5C62"}
                            />
                          </View>
                        ) : (
                          <View class="w-[16px] shrink-0" />
                        )}

                        <View
                          role="button"
                          accessible
                          accessibilityLabel={`选择目录 ${row.folder.name}`}
                          onPress={() => apiSaveTargetFolderId.set(row.folder.id)}
                          class="flex-1 min-w-0 flex-row items-center gap-1.5"
                        >
                          <Icon name="folder" size={12.5} color={accent().icon} />
                          <Text
                            class={`text-[12px] truncate ${
                              isSel()
                                ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                                : "text-[#1D1D1F] dark:text-[#E5E5EA]"
                            }`}
                          >
                            {row.folder.name}
                          </Text>
                          <Text class="text-[11px] text-[#8E8E93] shrink-0" style={TABULAR_NUMS_STYLE}>
                            ({row.count})
                          </Text>
                        </View>
                      </View>

                      {isSel() && <Icon name="check" size={12} color={accent().icon} />}
                    </View>

                    {saveTreeCreating() &&
                      apiSaveTargetFolderId() === row.folder.id &&
                      renderInlineCreator(row.depth + 1)}
                  </View>
                );
              })}
            </Scroll>
          </View>
        </View>

        <View class="flex-row justify-end gap-2 pt-1">
          <UiButton
            size="sm"
            variant="secondary"
            label="取消"
            onPress={() => apiSaveDialogOpen.set(false)}
          />
          <UiButton
            size="sm"
            variant="primary"
            icon="save"
            label="保存"
            accessibilityLabel="确认保存接口"
            onPress={() => confirmSaveActiveTabDialog()}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiProdConfirmDialog() {
  const env = () => activeEnvironment();
  const tab = () => activeApiTab();

  return (
    <UiDialog
      open={apiProdConfirmOpen()}
      onOpenChange={(open) => apiProdConfirmOpen.set(open)}
      title="生产环境写操作确认"
      widthClass="w-[460px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="rounded-[9px] p-3 bg-[#FF3B30]/10 border border-[#FF3B30]/30 flex-col gap-1">
          <Text class="text-[12.5px] font-semibold text-[#FF3B30] dark:text-[#FF453A]">
            当前环境「{env()?.name ?? "Prod"}」已开启生产环境保护
          </Text>
          <Text class="text-[12px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
            {tab().draft.method} {tab().draft.url}
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <UiCheckbox
            checked={apiProdBypassSession()}
            accessibilityLabel="本次会话不再提醒生产环境发送确认"
            onChange={(v) => apiProdBypassSession.set(v)}
          />
          <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">
            本次会话内不再对此提示确认
          </Text>
        </View>

        <View class="flex-row justify-end gap-2 pt-1">
          <UiButton
            size="sm"
            variant="secondary"
            label="取消"
            onPress={() => apiProdConfirmOpen.set(false)}
          />
          <UiButton
            size="sm"
            variant="destructive"
            icon="send"
            label={`确认发送 ${tab().draft.method}`}
            onPress={() => {
              apiProdConfirmOpen.set(false);
              void sendActiveApiRequest({ skipProdConfirm: true });
            }}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiUnsavedCloseConfirmDialog() {
  const pendingIds = () => apiPendingCloseTabIds();
  const pendingTabs = () => {
    const idSet = new Set(pendingIds());
    return apiTabs().filter((t) => idSet.has(t.tabId));
  };
  const dirtyTabs = () => pendingTabs().filter((t) => isApiTabUnsavedDirty(t));
  const cleanIds = () =>
    pendingTabs()
      .filter((t) => !isApiTabUnsavedDirty(t))
      .map((t) => t.tabId);

  return (
    <UiDialog
      open={apiUnsavedCloseConfirmOpen()}
      onOpenChange={(open) => apiUnsavedCloseConfirmOpen.set(open)}
      title="未保存的请求修改"
      widthClass="w-[460px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <Text class="text-[12.5px] leading-[18px] text-[#5C5C62] dark:text-[#AEAEB2]">
          以下 {dirtyTabs().length} 个标签页包含尚未保存的改动，关闭后草稿修改将丢失（可选择先保存或强制关闭）：
        </Text>

        <Scroll class="max-h-[160px] min-h-0" contentClass="flex-col gap-1">
          {dirtyTabs().map((tItem) => (
            <View class="px-2.5 py-1.5 rounded-[7px] bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex-row items-center gap-2">
              <Text
                class="w-[38px] text-[10.5px] font-bold shrink-0"
                style={{ color: apiMethodColor(tItem.draft.method, isDark()) }}
              >
                {tItem.draft.method}
              </Text>
              <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate flex-1 min-w-0">
                {tItem.draft.name || tItem.draft.url || "未命名请求"}
              </Text>
            </View>
          ))}
        </Scroll>

        <View class="flex-row items-center justify-end gap-2 pt-1 flex-wrap">
          <UiButton
            size="sm"
            variant="secondary"
            label="取消"
            onPress={() => apiUnsavedCloseConfirmOpen.set(false)}
          />
          {cleanIds().length > 0 && (
            <UiButton
              size="sm"
              variant="secondary"
              label={`仅关闭已保存 (${cleanIds().length})`}
              onPress={() => {
                apiUnsavedCloseConfirmOpen.set(false);
                closeApiTabsImmediate(cleanIds());
              }}
            />
          )}
          {dirtyTabs().length === 1 && Boolean(dirtyTabs()[0]!.savedId) && (
            <UiButton
              size="sm"
              variant="primary"
              icon="save"
              label="保存并关闭"
              onPress={() => {
                const target = dirtyTabs()[0]!;
                apiUnsavedCloseConfirmOpen.set(false);
                saveTabToCollection(target.tabId);
                closeApiTabsImmediate(pendingIds());
              }}
            />
          )}
          <UiButton
            size="sm"
            variant="destructive"
            icon="x"
            label="强制关闭"
            onPress={() => {
              apiUnsavedCloseConfirmOpen.set(false);
              closeApiTabsImmediate(pendingIds());
            }}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiResponseDiffDialog() {
  const snaps = () => activeApiTab().recentResponses;
  const snapItems = () =>
    snaps().map((s, idx) => ({
      value: s.id,
      title: `#${snaps().length - idx} · ${s.result.status} · ${s.result.timing.totalMs}ms`,
    }));

  const formatSnapBody = (id: string) => {
    const s = snaps().find((x) => x.id === id) ?? snaps()[0];
    if (!s) return "";
    return s.result.responseBody.prettyJson ?? s.result.responseBody.text ?? "";
  };

  const diffRows = computed(() =>
    buildResponseLineDiff(formatSnapBody(apiDiffLeftId()), formatSnapBody(apiDiffRightId())),
  );

  return (
    <UiDialog
      open={apiDiffDialogOpen()}
      onOpenChange={(open) => apiDiffDialogOpen.set(open)}
      title="响应体对比 (Diff)"
      widthClass="w-[820px] max-w-[94%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center gap-3">
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <Text class="text-[11.5px] text-[#FF3B30] dark:text-[#FF453A] font-semibold shrink-0">
              基准 (-):
            </Text>
            <View class="flex-1 min-w-0">
              <AppleSelect
                value={apiDiffLeftId()}
                items={snapItems()}
                onChange={(v) => apiDiffLeftId.set(v)}
              />
            </View>
          </View>
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <Text class="text-[11.5px] text-[#248A3D] dark:text-[#30D158] font-semibold shrink-0">
              对比 (+):
            </Text>
            <View class="flex-1 min-w-0">
              <AppleSelect
                value={apiDiffRightId()}
                items={snapItems()}
                onChange={(v) => apiDiffRightId.set(v)}
              />
            </View>
          </View>
        </View>

        <View class="h-[360px] rounded-[9px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
          <Scroll class="flex-1 min-h-0" contentClass="py-1 flex-col">
            {diffRows().map((row) => (
              <View
                class={`px-3 py-0.5 flex-row items-start gap-2 ${
                  row.kind === "add"
                    ? "bg-[#34C759]/14"
                    : row.kind === "del"
                      ? "bg-[#FF3B30]/14"
                      : ""
                }`}
              >
                <Text
                  class={`w-[12px] text-[11.5px] font-mono font-bold shrink-0 ${
                    row.kind === "add"
                      ? "text-[#248A3D] dark:text-[#30D158]"
                      : row.kind === "del"
                        ? "text-[#FF3B30] dark:text-[#FF453A]"
                        : "text-[#8E8E93]"
                  }`}
                >
                  {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
                </Text>
                <Text class="text-[11.5px] font-mono text-[#1D1D1F] dark:text-[#F5F5F7] flex-1 min-w-0">
                  {row.line || " "}
                </Text>
              </View>
            ))}
          </Scroll>
        </View>

        <View class="flex-row justify-end">
          <UiButton
            size="sm"
            variant="primary"
            label="关闭"
            onPress={() => apiDiffDialogOpen.set(false)}
          />
        </View>
      </View>
    </UiDialog>
  );
}

export function ApiCommandPaletteDialog() {
  const dark = () => isDark();
  const kw = () => paletteQuery().trim().toLowerCase();

  const matchedRequests = () =>
    apiSavedRequests()
      .filter(
        (r) =>
          !kw() ||
          r.draft.name.toLowerCase().includes(kw()) ||
          r.draft.url.toLowerCase().includes(kw()) ||
          r.draft.method.toLowerCase().includes(kw()),
      )
      .slice(0, 12);

  const matchedEnvs = () =>
    apiEnvironments().filter((e) => !kw() || e.name.toLowerCase().includes(kw()));

  const quickCommands = [
    {
      id: "cmd_new_http",
      label: "新建 HTTP 请求标签页",
      shortcut: "Ctrl+T",
      icon: "plus" as const,
      run: () => createNewApiTab(),
    },
    {
      id: "cmd_import",
      label: "导入 cURL / OpenAPI / Postman",
      icon: "download" as const,
      run: () => openApiImportDialog("curl"),
    },
    {
      id: "cmd_env",
      label: "管理环境变量与矩阵对比",
      icon: "globe" as const,
      run: () => {
        apiEnvDialogSection.set("env");
        apiEnvDialogOpen.set(true);
      },
    },
    {
      id: "cmd_send",
      label: "发送当前请求",
      shortcut: "Ctrl+Enter",
      icon: "send" as const,
      run: () => void sendActiveApiRequest(),
    },
  ].filter((c) => !kw() || c.label.toLowerCase().includes(kw()));

  return (
    <UiDialog
      open={apiCommandPaletteOpen()}
      onOpenChange={(open) => {
        if (!open) paletteQuery.set("");
        apiCommandPaletteOpen.set(open);
      }}
      title="快速命令面板 (Ctrl+K)"
      widthClass="w-[540px] max-w-[92%]"
    >
      <View class="flex-col gap-2.5">
        <UiInput
          icon="search"
          clearable
          value={paletteQuery()}
          placeholder="搜索已保存接口、环境或快捷操作…"
          accessibilityLabel="命令面板搜索"
          onChange={(v) => paletteQuery.set(v)}
        />

        <Scroll class="h-[310px] min-h-0" contentClass="flex-col gap-1 pr-1">
          {matchedRequests().length > 0 && (
            <View class="flex-col gap-0.5">
              <Text class="px-2 py-0.5 text-[10.5px] font-semibold text-[#8E8E93]">
                接口集合
              </Text>
              {matchedRequests().map((r) => (
                <View
                  role="button"
                  accessible
                  accessibilityLabel={`命令打开接口 ${r.draft.name}`}
                  onPress={() => {
                    openSavedRequestInTab(r.id);
                    apiCommandPaletteOpen.set(false);
                    paletteQuery.set("");
                  }}
                  class="px-2.5 py-1.5 rounded-[7px] flex-row items-center justify-between gap-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                >
                  <View class="flex-row items-center gap-2 min-w-0 flex-1">
                    <Text
                      class="w-[36px] text-[10px] font-bold shrink-0"
                      style={{ color: apiMethodColor(r.draft.method, dark()) }}
                    >
                      {r.draft.method}
                    </Text>
                    <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {r.draft.name}
                    </Text>
                  </View>
                  <Text class="text-[11px] font-mono text-[#8E8E93] truncate max-w-[200px]">
                    {r.draft.url}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {matchedEnvs().length > 0 && (
            <View class="flex-col gap-0.5 pt-1">
              <Text class="px-2 py-0.5 text-[10.5px] font-semibold text-[#8E8E93]">
                切换环境变量
              </Text>
              {matchedEnvs().map((e) => (
                <View
                  role="button"
                  accessible
                  accessibilityLabel={`命令切换环境 ${e.name}`}
                  onPress={() => {
                    setActiveApiEnv(e.id);
                    apiCommandPaletteOpen.set(false);
                    paletteQuery.set("");
                  }}
                  class="px-2.5 py-1.5 rounded-[7px] flex-row items-center justify-between gap-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                >
                  <View class="flex-row items-center gap-2">
                    <View
                      class="w-[7px] h-[7px] rounded-full"
                      style={{ backgroundColor: envColorHex(e.color, dark()) }}
                    />
                    <Text class="text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7]">{e.name}</Text>
                  </View>
                  {apiActiveEnvId() === e.id && (
                    <Icon name="check" size={12} color={dark() ? "#30D158" : "#248A3D"} />
                  )}
                </View>
              ))}
            </View>
          )}

          {quickCommands.length > 0 && (
            <View class="flex-col gap-0.5 pt-1">
              <Text class="px-2 py-0.5 text-[10.5px] font-semibold text-[#8E8E93]">
                快捷动作
              </Text>
              {quickCommands.map((cmd) => (
                <View
                  role="button"
                  accessible
                  accessibilityLabel={cmd.label}
                  onPress={() => {
                    apiCommandPaletteOpen.set(false);
                    paletteQuery.set("");
                    cmd.run();
                  }}
                  class="px-2.5 py-1.5 rounded-[7px] flex-row items-center justify-between gap-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                >
                  <View class="flex-row items-center gap-2">
                    <Icon name={cmd.icon} size={13} color={dark() ? "#AEAEB2" : "#515156"} />
                    <Text class="text-[12px] text-[#1D1D1F] dark:text-[#F5F5F7]">{cmd.label}</Text>
                  </View>
                  {Boolean(cmd.shortcut) && (
                    <Text class="text-[10.5px] text-[#8E8E93]">{cmd.shortcut}</Text>
                  )}
                </View>
              ))}
            </View>
          )}
        </Scroll>
      </View>
    </UiDialog>
  );
}

const FOLDER_PRE_TEMPLATES: Array<{ label: string; code: string }> = [
  {
    label: "+ 统一鉴权头",
    code: [
      'const tok = ctx.env.get("token");',
      "if (tok && !ctx.request.headers.has(\"Authorization\")) {",
      '  ctx.request.headers.set("Authorization", "Bearer " + tok);',
      "}",
    ].join("\n"),
  },
  {
    label: "+ 自动登录换 Token",
    code: [
      'if (!ctx.env.get("token")) {',
      '  const res = await ctx.fetch(ctx.env.get("base_url") + "/oauth/token", { method: "POST" });',
      "  const data = res.json();",
      '  if (data.access_token) ctx.env.set("token", data.access_token);',
      "}",
    ].join("\n"),
  },
];

const FOLDER_POST_TEMPLATES: Array<{ label: string; code: string }> = [
  {
    label: "+ 统一校验状态<500",
    code: [
      'ctx.test("目录公共断言：无 5xx 异常", () => {',
      "  ctx.expect(ctx.response.status).toBeLessThan(500);",
      "});",
    ].join("\n"),
  },
];

export function ApiFolderScriptDialog() {
  const folder = () => apiFolders().find((f) => f.id === apiFolderScriptTargetId()) ?? null;
  const isPre = () => apiFolderScriptPhase() === "pre";

  const appendTemplate = (code: string) => {
    const f = folder();
    if (!f) return;
    const cur = (isPre() ? f.preScript : f.postScript) ?? "";
    const next = cur.trim() ? `${cur.trimEnd()}\n\n${code}` : code;
    updateApiFolderScripts(f.id, isPre() ? { preScript: next } : { postScript: next });
  };

  return (
    <UiDialog
      open={apiFolderScriptDialogOpen()}
      onOpenChange={(o) => apiFolderScriptDialogOpen.set(o)}
      title={`目录公共脚本 · ${folder()?.name ?? "未选择"}`}
      widthClass="w-[680px] max-w-[95%]"
    >
      <View class="flex-col gap-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <AppleSegmented<"pre" | "post">
            size="sm"
            class="w-[216px] shrink-0"
            value={apiFolderScriptPhase()}
            options={[
              { value: "pre", label: "前置公共脚本" },
              { value: "post", label: "后置公共断言" },
            ]}
            onChange={(p) => apiFolderScriptPhase.set(p)}
          />
          <View class="flex-row items-center gap-1 flex-wrap">
            {(isPre() ? FOLDER_PRE_TEMPLATES : FOLDER_POST_TEMPLATES).map((tpl) => (
              <UiButton
                size="xs"
                variant="secondary"
                label={tpl.label}
                onPress={() => appendTemplate(tpl.code)}
              />
            ))}
          </View>
        </View>

        <Text class="text-[11.5px] text-[#5C5C62] dark:text-[#98989D]">
          {isPre()
            ? "该目录及所有子目录下的接口发包前自动按层级继承执行（先父目录，后子目录，最后单接口脚本）。"
            : "该目录及所有子目录下的接口收到响应后自动按层级继承执行，适合统一校验响应码或刷新过期 Token。"}
        </Text>

        <View class="h-[290px] flex-col">
          {isPre() ? (
            <ApiCodeEditor
              value={folder()?.preScript ?? ""}
              language="javascript"
              scriptScope="api-pre"
              softWrap
              showStatusBar
              placeholder="// 示例：为整个目录下的接口统一注入 HMAC 签名或登录态 Bearer Token"
              onChange={({ value }) => {
                const f = folder();
                if (f) updateApiFolderScripts(f.id, { preScript: value });
              }}
              accessibilityLabel="目录前置公共脚本编辑器"
            />
          ) : (
            <ApiCodeEditor
              value={folder()?.postScript ?? ""}
              language="javascript"
              scriptScope="api-post"
              softWrap
              showStatusBar
              placeholder="// 示例：目录级公共后置断言 ctx.test(...)"
              onChange={({ value }) => {
                const f = folder();
                if (f) updateApiFolderScripts(f.id, { postScript: value });
              }}
              accessibilityLabel="目录后置公共脚本编辑器"
            />
          )}
        </View>

        <View class="flex-row justify-end">
          <UiButton
            size="sm"
            variant="primary"
            label="完成"
            onPress={() => apiFolderScriptDialogOpen.set(false)}
          />
        </View>
      </View>
    </UiDialog>
  );
}
