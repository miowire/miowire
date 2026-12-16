import { Clipboard, Scroll, Text, View } from "nsh";
import {
  Icon,
  UiBadge,
  UiButton,
  UiContextMenu,
  UiMenu,
  UiMenuItem,
  UiMenuSeparator,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
} from "../../ui";
import { GridCellInput } from "../ApiKvGrid";
import { t } from "../../i18n";
import {
  activeApiTab,
  activeApiTabId,
  apiFolders,
  apiRecordToCapture,
  apiSavedRequests,
  apiSplitAxis,
  apiTabs,
  cancelActiveApiRequest,
  closeAllApiTabs,
  closeOtherApiTabs,
  closeRightApiTabs,
  copyActiveAsCurl,
  copyTabAsCurl,
  createNewApiTab,
  duplicateApiTab,
  getEnvMap,
  getFolderBreadcrumbPath,
  getGlobalsMap,
  getSecretVarKeySet,
  openFolderScriptDialog,
  openResponseDiffModal,
  openSaveAsDialogForTab,
  openSaveDialogForActiveTab,
  requestCloseApiTabs,
  saveActiveTabToCollection,
  saveTabToCollection,
  sendActiveApiRequest,
  shapeHostFromApiLab,
  toggleActiveResponseCollapsed,
  toggleActiveWsConnection,
  updateActiveDraft,
  updateActiveUrlWithParamSync,
  updateApiUiPrefs,
} from "../../store/apiStore";
import {
  apiCodeGenDialogOpen,
  apiCommandPaletteOpen,
  apiEnvDialogOpen,
  apiEnvDialogSection,
  openApiImportDialog,
} from "../../store/apiStore";
import { apiMethodColor, interpolateTemplatePreview } from "../../store/apiParsers";
import type { ApiHttpMethod } from "../../types/api";

const METHODS: ApiHttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "WS"];

export function ApiTabBar() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const tab = () => activeApiTab();
  const draft = () => tab().draft;
  const isWs = () => draft().method === "WS";

  const urlPreview = () => {
    const raw = draft().url.trim();
    if (!raw.includes("{{")) return null;
    return interpolateTemplatePreview(raw, getEnvMap(), getGlobalsMap(), {
      secretKeys: getSecretVarKeySet(),
    });
  };

  const tabDisplayTitle = (tItem: ReturnType<typeof activeApiTab>): string => {
    const rawName = (tItem.draft.name || "").trim();
    const cleaned = rawName.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\s+/i, "").trim();
    const base = cleaned || tItem.draft.url || "未命名请求";
    const dupCount = apiTabs().filter((x) => {
      const xn = (x.draft.name || "").replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\s+/i, "").trim() || x.draft.url;
      return xn === base;
    }).length;
    if (dupCount > 1 && tItem.savedId) {
      const saved = apiSavedRequests().find((r) => r.id === tItem.savedId);
      const fldPath = saved?.folderId ? getFolderBreadcrumbPath(saved.folderId) : "";
      if (fldPath) return `${base} · ${fldPath}`;
    }
    return base;
  };

  const activeFolderName = () => {
    const sid = tab().savedId;
    if (!sid) return null;
    const saved = apiSavedRequests().find((r) => r.id === sid);
    return saved?.folderId ? getFolderBreadcrumbPath(saved.folderId) || null : null;
  };

  return (
    <View class="flex-col shrink-0">
      {/* Row 1: Calm Edge-to-Edge IDE Tab Strip + Quick Utility Toolbar */}
      <View class={`h-[34px] pl-2 pr-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
        <View class="flex-1 min-w-0 flex-row items-center gap-0.5 h-full">
          <Scroll horizontal class="flex-1 min-w-0 h-full" contentClass="flex-row items-center h-full">
            {apiTabs().map((tItem, tabIdx) => {
              const selected = () => tItem.tabId === activeApiTabId();
              return (
                <UiContextMenu
                  trigger={
                    <View
                      class={`h-full w-[184px] max-w-[184px] pl-2.5 pr-1.5 flex-row items-center gap-1 border-r ${borderCls} relative transition-colors shrink-0 overflow-hidden ${
                        selected()
                          ? "bg-white/75 dark:bg-[#1E1E22]"
                          : "bg-black/[0.015] dark:bg-white/[0.02] opacity-80 hover:opacity-100 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      }`}
                    >
                      {selected() && (
                        <View
                          class="h-[2px] left-0 right-0 top-0 absolute"
                          style={{ backgroundColor: accent().solid }}
                        />
                      )}
                      <View
                        role="tab"
                        accessible
                        accessibilityLabel={tItem.draft.name}
                        onPress={() => activeApiTabId.set(tItem.tabId)}
                        class="flex-1 min-w-0 flex-row items-center gap-1.5 overflow-hidden"
                      >
                        <Text
                          class="w-[30px] text-[10px] font-bold shrink-0"
                          style={{ color: apiMethodColor(tItem.draft.method, dark()) }}
                        >
                          {tItem.draft.method}
                        </Text>
                        <Text
                          class={`text-[11.5px] truncate flex-1 min-w-0 ${
                            selected()
                              ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                              : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                          }`}
                        >
                          {tabDisplayTitle(tItem)}
                        </Text>
                        {tItem.dirty && (
                          <View class="w-[5px] h-[5px] rounded-full bg-[#FF9500] shrink-0" />
                        )}
                      </View>
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`关闭标签 ${tItem.draft.name}`}
                        onPress={() => requestCloseApiTabs([tItem.tabId], false)}
                        class="w-[16px] h-[16px] rounded-[4px] items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] shrink-0"
                      >
                        <Icon name="x" size={10} color={dark() ? "#8E8E93" : "#5C5C62"} />
                      </View>
                    </View>
                  }
                >
                  <UiMenuItem
                    label="复制新建"
                    icon="plus"
                    onSelect={() => duplicateApiTab(tItem.tabId)}
                  />
                  <UiMenuItem
                    label="复制 cURL"
                    icon="copy"
                    onSelect={() => void copyTabAsCurl(tItem.tabId)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="保存"
                    icon="save"
                    onSelect={() => saveTabToCollection(tItem.tabId)}
                  />
                  <UiMenuItem
                    label="另存为"
                    icon="folder"
                    disabled={!tItem.savedId}
                    onSelect={() => openSaveAsDialogForTab(tItem.tabId)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="关闭"
                    shortcut="Ctrl+W"
                    onSelect={() => requestCloseApiTabs([tItem.tabId], false)}
                  />
                  <UiMenuItem
                    label="强制关闭"
                    onSelect={() => requestCloseApiTabs([tItem.tabId], true)}
                  />
                  <UiMenuSeparator />
                  <UiMenuItem
                    label="关闭其他"
                    disabled={apiTabs().length <= 1}
                    onSelect={() => closeOtherApiTabs(tItem.tabId, false)}
                  />
                  <UiMenuItem
                    label="强制关闭其他"
                    disabled={apiTabs().length <= 1}
                    onSelect={() => closeOtherApiTabs(tItem.tabId, true)}
                  />
                  <UiMenuItem
                    label="关闭右侧"
                    disabled={tabIdx >= apiTabs().length - 1}
                    onSelect={() => closeRightApiTabs(tItem.tabId, false)}
                  />
                  <UiMenuItem
                    label="强制关闭右侧"
                    disabled={tabIdx >= apiTabs().length - 1}
                    onSelect={() => closeRightApiTabs(tItem.tabId, true)}
                  />
                  <UiMenuItem
                    label="关闭所有"
                    shortcut="Ctrl+Shift+W"
                    onSelect={() => closeAllApiTabs(false)}
                  />
                  <UiMenuItem
                    label="强制关闭所有"
                    onSelect={() => closeAllApiTabs(true)}
                  />
                </UiContextMenu>
              );
            })}
          </Scroll>

          <UiToolbarIconButton
            testID="api-new-tab-btn"
            icon="plus"
            accessibilityLabel="新建请求标签页"
            tooltip="新建 HTTP 标签页 (Ctrl+T)"
            onPress={() => createNewApiTab()}
          />
          <UiMenu
            align="start"
            placement="bottom"
            popupClass="min-w-[180px]"
            trigger={
              <View
                role="button"
                accessible
                accessibilityLabel="更多新建标签选项"
                class="w-[18px] h-[24px] rounded-[4px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
              >
                <Icon name="chevronDown" size={10.5} color={dark() ? "#98989D" : "#5C5C62"} />
              </View>
            }
          >
            <UiMenuItem
              label="新建 HTTP 请求"
              icon="send"
              shortcut="Ctrl+T"
              onSelect={() => createNewApiTab()}
            />
            <UiMenuItem
              label="新建 WebSocket 会话"
              icon="zap"
              onSelect={() =>
                createNewApiTab({
                  method: "WS",
                  name: "WebSocket 会话",
                  url: "wss://echo.websocket.events",
                })
              }
            />
            <UiMenuSeparator />
            <UiMenuItem
              label="从剪贴板导入 cURL"
              icon="download"
              onSelect={async () => {
                const clip = (await Clipboard.readText()) ?? "";
                if (!clip.trim()) {
                  openApiImportDialog("curl");
                } else {
                  updateActiveUrlWithParamSync(clip);
                }
              }}
            />
          </UiMenu>
        </View>

        <View class="flex-row items-center gap-0.5 shrink-0">
          <UiToolbarIconButton
            testID="api-palette-btn"
            icon="search"
            accessibilityLabel="命令面板"
            tooltip="快速搜索与命令面板 (Ctrl+K)"
            onPress={() => apiCommandPaletteOpen.set(true)}
          />
          <UiToolbarIconButton
            testID="api-import-btn"
            icon="download"
            accessibilityLabel="导入接口"
            tooltip="导入 cURL / OpenAPI / Postman"
            onPress={() => openApiImportDialog("curl")}
          />
          <UiToolbarIconButton
            testID="api-env-btn"
            icon="globe"
            accessibilityLabel="环境变量与 Cookie"
            tooltip="环境变量、矩阵与 Cookie"
            onPress={() => {
              apiEnvDialogSection.set("env");
              apiEnvDialogOpen.set(true);
            }}
          />
          <UiToolbarIconButton
            testID="api-codegen-btn"
            icon="code"
            accessibilityLabel="生成请求代码"
            tooltip="生成 cURL / Fetch / Python / Rust 代码"
            onPress={() => apiCodeGenDialogOpen.set(true)}
          />
          <UiMenu
            align="end"
            placement="bottom"
            popupClass="min-w-[172px]"
            trigger={
              <View
                testID="api-split-axis-btn"
                role="button"
                accessible
                accessibilityLabel="分栏方向与比例设置"
                tooltip={<UiTooltip text="分栏布局与比例" placement="bottom" />}
                class="w-[26px] h-[26px] rounded-[6px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
              >
                <Icon
                  name={apiSplitAxis() === "horizontal" ? "rows" : "columns"}
                  size={13.5}
                  color={dark() ? "#AEAEB2" : "#515156"}
                />
              </View>
            }
          >
            <UiMenuItem
              label="左右分栏"
              icon="rows"
              checked={apiSplitAxis() === "horizontal"}
              onSelect={() => updateApiUiPrefs({ splitAxis: "horizontal" })}
            />
            <UiMenuItem
              label="上下分栏"
              icon="columns"
              checked={apiSplitAxis() === "vertical"}
              onSelect={() => updateApiUiPrefs({ splitAxis: "vertical" })}
            />
            <UiMenuSeparator />
            <UiMenuItem
              label="请求区 40%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: 380 })}
            />
            <UiMenuItem
              label="均衡 50%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: null })}
            />
            <UiMenuItem
              label="请求区 65%"
              onSelect={() => updateApiUiPrefs({ requestPaneSize: 660 })}
            />
            <UiMenuSeparator />
            <UiMenuItem
              label={tab().responseCollapsed ? "展开响应面板" : "折叠响应面板"}
              onSelect={toggleActiveResponseCollapsed}
            />
          </UiMenu>
        </View>
      </View>

      {/* Row 2 (Full-Width Above Split, Reqable style): Editable Title + Unified Hero URL Omnibox + Standalone Send */}
      <View class={`border-b ${borderCls} bg-black/[0.01] dark:bg-white/[0.015] flex-col shrink-0`}>
        {/* Sub-row A: Folder chip + Inline Request Title + Compact Save Icon + Overflow Menu */}
        <View class={`h-[32px] px-3 border-b ${borderCls} flex-row items-center justify-between gap-2`}>
          <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
            {activeFolderName() && (
              <View class="flex-row items-center gap-1 px-1.5 py-0.5 rounded-[4px] bg-black/[0.04] dark:bg-white/[0.06] shrink-0">
                <Icon name="folder" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D] shrink-0">
                  {activeFolderName()}
                </Text>
              </View>
            )}
            <GridCellInput
              value={draft().name}
              placeholder="未命名接口（点击输入标题）"
              accessibilityLabel="请求名称"
              onChange={(name) => updateActiveDraft((prev) => ({ ...prev, name }))}
            />
          </View>

          <View class="flex-row items-center gap-0.5 shrink-0">
            <UiToolbarIconButton
              testID="api-save-btn"
              icon="save"
              active={tab().dirty}
              tone={tab().dirty ? "accent" : undefined}
              accessibilityLabel="保存请求"
              tooltip={tab().dirty ? "保存修改 (Ctrl+S)" : "保存请求 (Ctrl+S)"}
              onPress={saveActiveTabToCollection}
            />
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[220px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="更多接口与超时设置"
                  tooltip={<UiTooltip text="更多操作与请求选项" placement="bottom" />}
                  class="w-[24px] h-[24px] rounded-[5px] items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.09] shrink-0"
                >
                  <Icon name="moreHorizontal" size={13} color={dark() ? "#AEAEB2" : "#515156"} />
                </View>
              }
            >
              <UiMenuItem label="另存到集合…" icon="folder" onSelect={openSaveDialogForActiveTab} />
              <UiMenuItem label="复制标签页" icon="plus" onSelect={() => duplicateApiTab(tab().tabId)} />
              <UiMenuSeparator />
              <UiMenuItem
                label={`超时限制：${draft().options.timeoutMs / 1000}s（点击切换）`}
                icon="clock"
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      timeoutMs: prev.options.timeoutMs >= 30_000 ? 10_000 : 30_000,
                    },
                  }))
                }
              />
              <UiMenuItem
                label="自动跟随重定向 (3xx)"
                checked={draft().options.followRedirects}
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      followRedirects: !prev.options.followRedirects,
                    },
                  }))
                }
              />
              <UiMenuItem
                label="验证 HTTPS 服务端证书"
                checked={draft().options.verifyTls}
                onSelect={() =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    options: {
                      ...prev.options,
                      verifyTls: !prev.options.verifyTls,
                    },
                  }))
                }
              />
              <UiMenuSeparator />
              <UiMenuItem label="复制为 cURL" icon="copy" onSelect={() => void copyActiveAsCurl()} />
              <UiMenuItem label="生成请求代码…" icon="code" onSelect={() => apiCodeGenDialogOpen.set(true)} />
              <UiMenuItem
                label="对此域名注入弱网"
                icon="filter"
                onSelect={() => shapeHostFromApiLab(draft().url)}
              />
            </UiMenu>
          </View>
        </View>

        {/* Sub-row B: Full-Width Method + URL + Capture-Sync Toggle Capsule + Standalone Send CTA */}
        <View class="px-3 py-1.5 flex-row items-center gap-2">
          <View class="flex-1 min-w-0 h-[36px] rounded-[8px] border border-black/[0.11] dark:border-white/[0.13] bg-white/90 dark:bg-[#1A1A1D] flex-row items-center px-1.5 gap-1 focus-within:border-[#007AFF] dark:focus-within:border-[#0A84FF]">
            <UiMenu
              align="start"
              placement="bottom"
              popupClass="min-w-[116px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="选择请求方法"
                  class="h-[26px] px-1.5 rounded-[6px] flex-row items-center gap-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0"
                >
                  <Text
                    class="text-[12px] font-bold"
                    style={{ color: apiMethodColor(draft().method, dark()) }}
                  >
                    {draft().method}
                  </Text>
                  <Icon name="chevronDown" size={11} color={dark() ? "#98989D" : "#5C5C62"} />
                </View>
              }
            >
              {METHODS.map((m) => (
                <UiMenuItem
                  label={m}
                  checked={draft().method === m}
                  onSelect={() => updateActiveDraft((prev) => ({ ...prev, method: m }))}
                />
              ))}
            </UiMenu>

            <View class="w-[1px] h-[16px] bg-black/[0.10] dark:bg-white/[0.12] shrink-0" />

            <GridCellInput
              testID="api-url-input"
              value={draft().url}
              mono
              placeholder={t("apiUrlPlaceholder")}
              accessibilityLabel={t("apiUrlPlaceholder")}
              onChange={(nextUrl) => updateActiveUrlWithParamSync(nextUrl)}
            />

            <UiToolbarIconButton
              icon="activity"
              active={apiRecordToCapture()}
              tone={apiRecordToCapture() ? "accent" : undefined}
              accessibilityLabel="接口请求同步到抓包流"
              tooltip={apiRecordToCapture() ? "已开启：发包同步记入抓包流" : "已关闭：不记入抓包流"}
              onPress={() => updateApiUiPrefs({ recordToCapture: !apiRecordToCapture() })}
            />
          </View>

          {isWs() ? (
            <UiButton
              testID="api-ws-connect-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant={tab().wsView?.connected ? "destructive" : "primary"}
              icon={tab().wsView?.connected ? "square" : "play"}
              disabled={tab().sending}
              label={
                tab().sending
                  ? "连接中…"
                  : tab().wsView?.connected
                    ? t("apiWsDisconnectBtn")
                    : t("apiWsConnectBtn")
              }
              accessibilityLabel={tab().wsView?.connected ? t("apiWsDisconnectBtn") : t("apiWsConnectBtn")}
              onPress={() => void toggleActiveWsConnection()}
            />
          ) : tab().sending ? (
            <UiButton
              testID="api-cancel-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant="destructive"
              icon="x"
              label={t("apiCancelBtn")}
              onPress={cancelActiveApiRequest}
            />
          ) : (
            <UiButton
              testID="api-send-btn"
              size="md"
              class="h-[36px] px-4 shrink-0"
              variant="primary"
              icon="send"
              label={t("apiSendBtn")}
              accessibilityLabel="发送请求"
              onPress={() => void sendActiveApiRequest()}
            />
          )}
        </View>

        {urlPreview() && (
          <View
            role="button"
            accessible
            accessibilityLabel="查看或修改环境变量解析"
            onPress={() => {
              apiEnvDialogSection.set("env");
              apiEnvDialogOpen.set(true);
            }}
            class="mx-3 mb-1.5 px-2.5 py-0.5 rounded-[6px] bg-black/[0.025] dark:bg-white/[0.035] flex-row items-center justify-between gap-2"
          >
            <Text class="text-[11px] font-mono text-[#5C5C62] dark:text-[#98989D] truncate flex-1 min-w-0">
              {urlPreview()!.resolved}
            </Text>
            {urlPreview()!.unresolved.length > 0 && (
              <UiBadge
                label={`未定义变量: ${urlPreview()!.unresolved.join(", ")}`}
                tone="warning"
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}
