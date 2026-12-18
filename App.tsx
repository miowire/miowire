import { mount } from "nsh";
import { Window, type Backdrop } from "nsh/desktop";
import { AppShell } from "./src/components/AppShell";
import { setupDesktopIntegration } from "./src/store/desktopIntegration";
import {
  preferences,
  startSimulationLoop,
  windowMinimized,
  windowVisible,
} from "./src/store/miowireStore";
import type { WindowBackdrop } from "./src/types/miowire";

function resolveWindowBackdrop(pref: WindowBackdrop): Backdrop {
  if (pref === "none") return "none";
  if (pref === "acrylic") return "hud";
  return "window";
}

let appBootstrapped = false;

export function MioWireApp() {
  if (!appBootstrapped) {
    appBootstrapped = true;
    queueMicrotask(() => {
      startSimulationLoop();
      setupDesktopIntegration();
    });
  }

  return (
    <Window
      id="main"
      title="MioWire"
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

mount(MioWireApp);
