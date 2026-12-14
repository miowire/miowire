import { Scroll, Text, View } from "nsh";
import { AppleCard, Icon, UiBadge, isDark, useAccentPalette } from "../ui";
import { captureSubTab } from "../store/miowireStore";
import { t } from "../i18n";

/** Capture workspace shell prepared for Phase 1 MITM proxy & HTTP/HTTPS/WS/SSE/QUIC capture. */
export function CapturePage() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();

  return (
    <Scroll class="flex-1 min-h-0" contentClass="px-5 pt-2 pb-6 flex-col gap-3.5">
      <AppleCard class="p-4 flex-col gap-3">
        <View class="flex-row items-center justify-between gap-3 flex-wrap">
          <View class="flex-row items-center gap-2.5 min-w-0 flex-1">
            <View
              class="w-[34px] h-[34px] rounded-[10px] items-center justify-center shrink-0"
              style={{ backgroundColor: accent().softBg }}
            >
              <Icon name="activity" size={17} color={accent().icon} />
            </View>
            <View class="flex-col min-w-0 flex-1">
              <Text class="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {t("captureReadyTitle")}
              </Text>
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D]">
                {t("captureReadyDesc")}
              </Text>
            </View>
          </View>
          <UiBadge label={captureSubTab() === "flows" ? t("capturePhase1Badge") : t("captureFlows")} tone="primary" />
        </View>

        <View class="h-[1px] bg-black/[0.06] dark:bg-white/[0.07]" />

        <View class="flex-row flex-wrap gap-2">
          <UiBadge label="HTTP/1.1 · HTTP/2" tone="neutral" />
          <UiBadge label="HTTPS MITM (Root CA)" tone="neutral" />
          <UiBadge label="WebSocket · SSE" tone="neutral" />
          <UiBadge label="QUIC → H2" tone="neutral" />
          <UiBadge label={t("captureUpstreamBadge")} tone="neutral" />
        </View>
      </AppleCard>

      <AppleCard class="p-5 items-center justify-center gap-2 min-h-[260px]">
        <View
          class="w-[42px] h-[42px] rounded-full items-center justify-center"
          style={{ backgroundColor: dark() ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)" }}
        >
          <Icon name="layers" size={20} color={dark() ? "#AEAEB2" : "#515156"} />
        </View>
        <Text class="text-[13.5px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          {t("captureEmptyTitle")}
        </Text>
        <Text class="text-[12px] text-[#5C5C62] dark:text-[#98989D] text-center max-w-[460px]">
          {t("captureEmptyDesc")}
        </Text>
      </AppleCard>
    </Scroll>
  );
}
