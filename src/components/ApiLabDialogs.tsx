import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import {
  AppleCodeEditor,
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
  isDark,
} from "../ui";
import { t } from "../i18n";
import {
  activeApiTab,
  apiActiveEnvId,
  apiAutoCookies,
  apiCodeGenDialogOpen,
  apiCodeGenLang,
  apiCookies,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  apiEnvSelectedId,
  apiEnvironments,
  apiFolders,
  apiGlobalVars,
  apiImportDialogMode,
  apiImportDialogOpen,
  apiImportInputText,
  apiSaveDialogOpen,
  apiSaveDraftName,
  apiSaveNewFolderName,
  apiSaveTargetFolderId,
  clearAllApiCookies,
  confirmSaveActiveTabDialog,
  createApiEnvironment,
  deleteApiCookie,
  deleteApiEnvironment,
  getEnvMap,
  getGlobalsMap,
  importIntoApiLab,
  setActiveApiEnv,
  updateApiUiPrefs,
  updateEnvironmentVariables,
} from "../store/apiStore";
import {
  generateCodeSnippet,
  importOpenApiOrPostmanJson,
  looksLikeCurlCommand,
  nextApiId,
  parseCurlCommand,
} from "../store/apiParsers";
import { pushToast } from "../store/miowireStore";
import type { ApiEnvVarRow } from "../types/api";

const newEnvNameInput = signal<string>("");
const importInlineError = signal<string | null>(null);

export function ApiImportDialog() {
  const dark = () => isDark();

  const livePreviewLabel = () => {
    const raw = apiImportInputText().trim();
    if (!raw) return null;
    if (looksLikeCurlCommand(raw)) {
      const p = parseCurlCommand(raw);
      return p ? `cURL · ${p.method} ${p.url}` : "无法识别完整 URL";
    }
    const oa = importOpenApiOrPostmanJson(raw);
    return oa ? oa.summaryLabel : null;
  };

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
              importInlineError.set(null);
            }}
          />
        </View>

        {livePreviewLabel() && (
          <View class="flex-row items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-[#007AFF]/8 dark:bg-[#0A84FF]/14 border border-[#007AFF]/20 min-w-0">
            <Icon name="check" size={11.5} color={isDark() ? "#64D2FF" : "#007AFF"} />
            <Text class="text-[11.5px] font-medium text-[#007AFF] dark:text-[#64D2FF] truncate flex-1 min-w-0">
              {livePreviewLabel()}
            </Text>
          </View>
        )}

        <View class="h-[260px]">
          <AppleCodeEditor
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
              importInlineError.set(null);
            }}
            accessibilityLabel="导入接口内容输入框"
          />
        </View>

        {importInlineError() && (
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
  const currentVarRows = (): ApiEnvVarRow[] => {
    const sel = apiEnvSelectedId();
    if (sel === "__globals__") return apiGlobalVars();
    return apiEnvironments().find((e) => e.id === sel)?.variables ?? [];
  };

  const commitRows = (rows: ApiEnvVarRow[]) => {
    updateEnvironmentVariables(apiEnvSelectedId(), rows);
  };

  return (
    <UiDialog
      open={apiEnvDialogOpen()}
      onOpenChange={(open) => apiEnvDialogOpen.set(open)}
      title={t("apiEnvDialogTitle")}
      widthClass="w-[780px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <AppleSegmented<"env" | "cookies">
            size="sm"
            class="w-[260px]"
            value={apiEnvDialogSection()}
            options={[
              { value: "env", label: "环境变量 (Env)" },
              { value: "cookies", label: `Cookie (${apiCookies().length})` },
            ]}
            onChange={(sec) => apiEnvDialogSection.set(sec)}
          />

          {apiEnvDialogSection() === "cookies" ? (
            <View class="flex-row items-center gap-3">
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
          ) : (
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
          )}
        </View>

        {apiEnvDialogSection() === "env" ? (
          <View class="h-[340px] flex-row gap-3 min-h-0">
            {/* Left: Globals + Named Environments */}
            <View class="w-[210px] shrink-0 flex-col rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-2 gap-1.5">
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
                          class={`w-[6px] h-[6px] rounded-full shrink-0 ${
                            isActive() ? "bg-[#34C759] dark:bg-[#30D158]" : "bg-[#AEAEB2]/40"
                          }`}
                        />
                        <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {env.name}
                        </Text>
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

            {/* Right: Variable Key-Value Table */}
            <View class="flex-1 min-w-0 flex-col rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
              <View class="h-[32px] px-3 bg-black/[0.03] dark:bg-white/[0.04] border-b border-black/[0.06] dark:border-white/[0.08] flex-row items-center justify-between">
                <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {apiEnvSelectedId() === "__globals__"
                    ? "全局变量（所有环境共享，同名时由当前环境覆盖）"
                    : apiEnvironments().find((e) => e.id === apiEnvSelectedId())?.name ?? ""}
                </Text>
                {apiEnvSelectedId() !== "__globals__" && (
                  <UiButton
                    size="sm"
                    variant={apiActiveEnvId() === apiEnvSelectedId() ? "secondary" : "primary"}
                    label={apiActiveEnvId() === apiEnvSelectedId() ? "当前使用中" : "设为当前环境"}
                    disabled={apiActiveEnvId() === apiEnvSelectedId()}
                    onPress={() => setActiveApiEnv(apiEnvSelectedId())}
                  />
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
                        tooltip={row.secret ? "密文（对 AI 掩码）" : "普通文本"}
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
        ) : (
          <View class="h-[340px] rounded-[10px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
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
  const snippet = computed(() =>
    generateCodeSnippet(activeApiTab().draft, getEnvMap(), getGlobalsMap(), apiCodeGenLang()),
  );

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
              await Clipboard.writeText(snippet());
              pushToast({ title: "已复制生成代码到剪贴板", tone: "success" });
            }}
          />
        </View>

        <View class="h-[260px]">
          <AppleCodeEditor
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
  const folderOptions = () => [
    { value: "__root__", title: "根目录（未分组）" },
    ...apiFolders().map((f) => ({ value: f.id, title: f.name })),
  ];

  return (
    <UiDialog
      open={apiSaveDialogOpen()}
      onOpenChange={(open) => apiSaveDialogOpen.set(open)}
      title={t("apiSaveDialogTitle")}
      widthClass="w-[440px] max-w-[92%]"
    >
      <View class="flex-col gap-3">
        <View class="flex-col gap-1">
          <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">接口名称</Text>
          <UiInput
            value={apiSaveDraftName()}
            placeholder="例如：POST 用户登录"
            onChange={(v) => apiSaveDraftName.set(v)}
          />
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">所属目录</Text>
          <AppleSelect
            value={apiSaveTargetFolderId()}
            items={folderOptions()}
            onChange={(val) => apiSaveTargetFolderId.set(val)}
          />
        </View>

        <View class="flex-col gap-1">
          <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
            或新建目录（留空则使用上方目录）
          </Text>
          <UiInput
            value={apiSaveNewFolderName()}
            placeholder="新目录名称（可选）"
            onChange={(v) => apiSaveNewFolderName.set(v)}
          />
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
            icon="check"
            label="保存"
            onPress={() => confirmSaveActiveTabDialog()}
          />
        </View>
      </View>
    </UiDialog>
  );
}
