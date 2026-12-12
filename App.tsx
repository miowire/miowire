import { mount, signal } from "nsh";
import { Window, type Backdrop } from "nsh/desktop";
import { AppShell } from "./src/components/AppShell";
import { preferences, startSimulationLoop } from "./src/store/miopipeStore";
import type { WindowBackdrop } from "./src/types/miopipe";

function resolveWindowBackdrop(pref: WindowBackdrop): Backdrop {
  if (pref === "none") return "none";
  if (pref === "acrylic") return "hud";
  return "window";
}

export function MioPipeApp() {
  const open = signal(true);
  startSimulationLoop();

  return (
    <Window
      id="main"
      title="MioPipe"
      open={open()}
      titleBar={{ style: "hidden", height: 42 }}
      defaultSize={{ width: 1080, height: 730 }}
      minSize={{ width: 820, height: 540 }}
      defaultPosition="center"
      backdrop={resolveWindowBackdrop(preferences().windowBackdrop)}
      restoreBounds
      onOpenChange={({ open: nextOpen }) => {
        open.set(nextOpen);
      }}
    >
      <AppShell />
    </Window>
  );
}

mount(MioPipeApp);
