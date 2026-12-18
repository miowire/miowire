import process from "process";
import { effect } from "nsh";
import {
  Application,
  Menu,
  Tray,
  Window,
  isAvailable as desktopAvailable,
  type MenuItem,
} from "nsh/desktop";
import trayIcon from "../../assets/tray.png";
import {
  engineRunning,
  globalBypass,
  globalExpiresAt,
  onWindowVisibilityChanged,
  pipes,
  preferences,
  setGlobalCountdown,
  shutdownCleanup,
  toggleEngine,
  toggleGlobalBypass,
  uiActive,
  updatePipeGroup,
  windowMinimized,
  windowVisible,
} from "./miowireStore";
import { t } from "../i18n";

let desktopWired = false;

/** Brings the main MioWire window back from tray or minimized state. */
export function showMainWindow(): void {
  windowVisible.set(true);
  windowMinimized.set(false);
  const win = Window.get("main");
  if (win) {
    win.restore();
    win.show();
    win.focus();
  }
}

/** Wires native desktop lifecycle, quit mode, visibility telemetry suspend, and system tray. */
export function setupDesktopIntegration(): () => void {
  if (!desktopAvailable || desktopWired) {
    return () => {};
  }
  desktopWired = true;

  const stopReopen = Application.on("reopen", showMainWindow);
  const stopSecond = Application.on("secondInstance", showMainWindow);
  const stopQuit = Application.on("quit", () => {
    return shutdownCleanup();
  });

  effect(() => {
    const minTray = preferences().minimizeToTray;
    Application.setQuitMode(minTray ? "explicit" : "platform");
  });

  let prevActive: boolean | null = null;
  effect(() => {
    const active = uiActive();
    if (prevActive === null) {
      prevActive = active;
      if (!active) queueMicrotask(() => onWindowVisibilityChanged(false));
      return;
    }
    if (active !== prevActive) {
      prevActive = active;
      queueMicrotask(() => onWindowVisibilityChanged(active));
    }
  });

  let menuBarHidden = false;
  let lastTraySignature = "";
  let trayTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const isRunning = engineRunning();
    const bypass = globalBypass();
    const prefs = preferences();
    const pipeList = pipes();
    const visible = windowVisible();
    const hasGlobalTimer = globalExpiresAt() !== null;

    if (process.platform !== "macos" && !menuBarHidden) {
      menuBarHidden = true;
      Menu.setApplicationMenu(null);
      Menu.setMenuBar("autoHide");
    }

    const pipesSlice = pipeList.slice(0, 12);
    const pipeSig = pipesSlice.map((p) => `${p.id}:${p.name}:${p.enabled ? 1 : 0}`).join("|");
    const traySig = `${isRunning ? 1 : 0}|${bypass ? 1 : 0}|${prefs.language}|${visible ? 1 : 0}|${hasGlobalTimer ? 1 : 0}|${pipeSig}`;
    if (traySig === lastTraySignature) {
      return;
    }

    const applyTrayUpdate = () => {
      lastTraySignature = traySig;
      const statusText = !isRunning
        ? t("statusStopped")
        : bypass
          ? t("statusBypass")
          : t("statusActive");
      const tooltip = !isRunning
        ? t("trayTooltipStopped")
        : bypass
          ? t("trayTooltipBypass")
          : t("trayTooltipActive");

      const trayMenu: (MenuItem | false | null | undefined)[] = [
        {
          label: `MioWire — ${statusText}`,
          disabled: true,
        },
        {
          label: bypass ? t("btnResumeShaping") : t("btnBypassAll"),
          checked: isRunning && bypass,
          onSelect: () => toggleGlobalBypass(),
        },
        {
          label: isRunning ? t("settingsWinDivertStop") : t("btnStartDriver"),
          onSelect: () => toggleEngine(),
        },
        { type: "separator" },
        pipesSlice.length > 0 && {
          label: t("trayPipesMenu"),
          submenu: pipesSlice.map((p) => ({
            label: p.name,
            checked: p.enabled,
            onSelect: () =>
              updatePipeGroup(p.id, (prev) => ({
                ...prev,
                enabled: !prev.enabled,
              })),
          })),
        },
        {
          label: t("trayCountdownMenu"),
          submenu: [
            { label: t("menuCountdown5m"), onSelect: () => setGlobalCountdown(5) },
            { label: t("menuCountdown15m"), onSelect: () => setGlobalCountdown(15) },
            { label: t("menuCountdown60m"), onSelect: () => setGlobalCountdown(60) },
            { type: "separator" },
            {
              label: t("menuCountdownCancel"),
              disabled: !hasGlobalTimer,
              onSelect: () => setGlobalCountdown(null),
            },
          ],
        },
        { type: "separator" },
        visible
          ? {
              label: t("trayHideWindow"),
              onSelect: () => {
                windowVisible.set(false);
              },
            }
          : {
              label: t("trayShowWindow"),
              onSelect: showMainWindow,
            },
        {
          label: t("trayQuit"),
          onSelect: () => {
            Application.quit();
          },
        },
      ];

      try {
        Tray.set({
          icon: trayIcon,
          tooltip,
          menu: trayMenu,
          onClick: showMainWindow,
        });
      } catch (err) {
        console.warn("[miowire] Tray.set failed:", err);
      }
    };

    if (trayTimer !== null) {
      clearTimeout(trayTimer);
      trayTimer = null;
    }
    if (!lastTraySignature) {
      applyTrayUpdate();
    } else {
      trayTimer = setTimeout(() => {
        trayTimer = null;
        applyTrayUpdate();
      }, 120);
    }
  });

  return () => {
    if (trayTimer !== null) {
      clearTimeout(trayTimer);
      trayTimer = null;
    }
    stopReopen();
    stopSecond();
    stopQuit();
    desktopWired = false;
  };
}
