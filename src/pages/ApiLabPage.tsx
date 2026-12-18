import { View, keymap } from "nsh";
import { UiSplitPane, UiSplitPaneGroup, UiToolbarIconButton } from "../ui";
import { ApiRequestPane } from "../components/api/ApiRequestPane";
import { ApiResponsePane, respSearchOpen } from "../components/api/ApiResponsePane";
import { ApiTabBar } from "../components/api/ApiTabBar";
import { ApiCollectionRunnerDialog } from "../components/ApiCollectionRunnerDialog";
import {
  ApiCodeGenDialog,
  ApiCommandPaletteDialog,
  ApiEnvAndCookieDialog,
  ApiFolderScriptDialog,
  ApiImportDialog,
  ApiProdConfirmDialog,
  ApiResponseDiffDialog,
  ApiSaveRequestDialog,
  ApiUnsavedCloseConfirmDialog,
} from "../components/ApiLabDialogs";
import {
  activeApiTab,
  activeApiTabId,
  apiCommandPaletteOpen,
  apiRequestPaneSize,
  apiSplitAxis,
  closeAllApiTabs,
  createNewApiTab,
  requestCloseApiTabs,
  saveActiveTabToCollection,
  sendActiveApiRequest,
  toggleActiveResponseCollapsed,
  updateApiUiPrefs,
} from "../store/apiStore";

export function ApiLabPage() {
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const tab = () => activeApiTab();
  const resp = () => tab().response;

  keymap.bind({
    "mod+enter": () => {
      void sendActiveApiRequest();
    },
    "mod+s": () => {
      saveActiveTabToCollection();
    },
    "mod+t": () => {
      createNewApiTab();
    },
    "mod+w": () => {
      requestCloseApiTabs([activeApiTabId()], false);
    },
    "mod+shift+w": () => {
      closeAllApiTabs(false);
    },
    "mod+k": () => {
      apiCommandPaletteOpen.update((v) => !v);
    },
    "mod+f": () => {
      if (resp()) {
        respSearchOpen.set(true);
      }
    },
  });


  return (
    <View class={`flex-1 min-h-0 flex-col border-t ${borderCls}`}>
      <ApiTabBar />

      {/* Split Request & Response Workbench Starting Below URL Bar */}
      <View class="flex-1 min-h-0">
        {[apiSplitAxis()].map((axis) => (
          <UiSplitPaneGroup
            hairline
            axis={axis}
            class="flex-1 min-h-0"
            onResize={({ sizes }) => {
              if (typeof sizes[0] === "number" && Number.isFinite(sizes[0])) {
                updateApiUiPrefs({ requestPaneSize: Math.round(sizes[0]) });
              }
            }}
          >
            <UiSplitPane
              size={tab().responseCollapsed ? undefined : (apiRequestPaneSize() ?? 500)}
              minSize={220}
              class="flex-col min-w-0 min-h-0 overflow-hidden"
            >
              <ApiRequestPane />
            </UiSplitPane>

            <UiSplitPane
              size={tab().responseCollapsed ? 38 : apiRequestPaneSize() ? undefined : 500}
              fixed={tab().responseCollapsed}
              minSize={tab().responseCollapsed ? 38 : 220}
              class="flex-col min-w-0 min-h-0 overflow-hidden"
            >
              {tab().responseCollapsed ? (
                <View class="flex-1 items-center pt-2">
                  <UiToolbarIconButton
                    icon="chevronLeft"
                    accessibilityLabel="展开响应面板"
                    tooltip="展开响应面板"
                    onPress={toggleActiveResponseCollapsed}
                  />
                </View>
              ) : (
                <ApiResponsePane />
              )}
            </UiSplitPane>
          </UiSplitPaneGroup>
        ))}
      </View>

      <ApiImportDialog />
      <ApiEnvAndCookieDialog />
      <ApiCodeGenDialog />
      <ApiSaveRequestDialog />
      <ApiUnsavedCloseConfirmDialog />
      <ApiProdConfirmDialog />
      <ApiResponseDiffDialog />
      <ApiCommandPaletteDialog />
      <ApiFolderScriptDialog />
      <ApiCollectionRunnerDialog />
    </View>
  );
}
