import { mount } from "nsh";
import { Window, type Backdrop } from "nsh/desktop";
import { AppShell } from "./src/components/AppShell";
import { setupDesktopIntegration } from "./src/store/desktopIntegration";
import {
  preferences,
  startSimulationLoop,
  windowMinimized,
  windowVisible,
} from "./src/store/miopipeStore";
import type { WindowBackdrop } from "./src/types/miopipe";

function resolveWindowBackdrop(pref: WindowBackdrop): Backdrop {
  if (pref === "none") return "none";
  if (pref === "acrylic") return "hud";
  return "window";
}

export function MioPipeApp() {
  startSimulationLoop();
  setupDesktopIntegration();

  return (
    <Window
      id="main"
      title="MioPipe"
      open={windowVisible()}
      titleBar={{ style: "hidden", height: 42 }}
      defaultSize={{ width: 1080, height: 730 }}
      minSize={{ width: 820, height: 540 }}
      defaultPosition="center"
      backdrop={resolveWindowBackdrop(preferences().windowBackdrop)}
      restoreBounds
      onOpenChange={({ open: nextOpen }) => {
        if (!nextOpen && preferences().minimizeToTray) {
          windowVisible.set(false);
        } else {
          windowVisible.set(nextOpen);
        }
      }}
      onModeChange={({ minimized }) => {
        windowMinimized.set(minimized);
      }}
    >
      <AppShell />
    </Window>
  );
}

mount(MioPipeApp);
