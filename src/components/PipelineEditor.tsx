import { Text, View, linkedSignal, signal } from "nsh";
import {
  AppleSegmented,
  Icon,
  TABULAR_NUMS_STYLE,
  UiBadge,
  UiButton,
  UiHelpPopover,
  UiNumberInput,
  UiSelect,
  UiSeparator,
  UiSlider,
  UiSwitch,
  isDark,
  useAccentPalette,
} from "../ui";
import { cloneDirectionalPipe } from "../store/ruleEngine";
import type {
  BandwidthUnit,
  BlockDirection,
  DirectionalPipe,
  ImpairmentDirection,
  PipeChannelSpec,
} from "../types/miowire";

const SPEED_PRESETS: Array<{ label: string; bps: number; unit: BandwidthUnit }> = [
  { label: "256 KB/s", bps: 256 * 1024, unit: "kbps" },
  { label: "1 MB/s", bps: 1024 * 1024, unit: "mbps" },
  { label: "5 MB/s", bps: 5 * 1024 * 1024, unit: "mbps" },
  { label: "20 MB/s", bps: 20 * 1024 * 1024, unit: "mbps" },
  { label: "100 MB/s", bps: 100 * 1024 * 1024, unit: "mbps" },
];

function ChannelLimitRow(props: {
  label: string;
  directionIcon: "arrowDown" | "arrowUp";
  bps: number | null;
  defaultBps: number;
  disabled?: boolean;
  onChangeBps: (bps: number | null) => void;
}) {
  const initialUnit: BandwidthUnit =
    (props.bps ?? props.defaultBps) >= 1024 * 1024 ? "mbps" : "kbps";
  const unit = signal<BandwidthUnit>(initialUnit);
  let prevBps = props.bps && props.bps > 0 ? props.bps : props.defaultBps;
  const lastBps = linkedSignal<number>(() => {
    if (props.bps !== null && props.bps > 0) {
      prevBps = props.bps;
    }
    return prevBps;
  });

  const accent = () => useAccentPalette();
  const enabled = () => props.bps !== null;

  const displayVal = () => {
    if (props.bps === null) return null;
    const u = unit();
    if (u === "mbps") return Math.round((props.bps / (1024 * 1024)) * 100) / 100;
    return Math.round(props.bps / 1024);
  };

  const commitValue = (val: number | null) => {
    if (val === null) return;
    const safeVal = Math.max(1, val);
    const bps =
      unit() === "mbps"
        ? Math.round(safeVal * 1024 * 1024)
        : Math.round(safeVal * 1024);
    lastBps.set(bps);
    props.onChangeBps(bps);
  };

  const toggleLimit = (checked: boolean) => {
    if (!checked) {
      props.onChangeBps(null);
    } else {
      const restore = lastBps() > 0 ? lastBps() : props.defaultBps;
      unit.set(restore >= 1024 * 1024 ? "mbps" : "kbps");
      props.onChangeBps(restore);
    }
  };

  return (
    <View class="flex-1 min-w-0 rounded-[11px] bg-black/[0.02] dark:bg-white/[0.03] border border-black/[0.05] dark:border-white/[0.06] p-2.5 flex-col gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Icon name={props.directionIcon} size={13.5} color={accent().icon} />
          <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
            {props.label}
          </Text>
        </View>
        <View class="flex-row items-center gap-2 shrink-0">
          {!enabled() && <UiBadge label="不限速" tone="neutral" />}
          <UiSwitch
            checked={enabled()}
            disabled={props.disabled}
            accessibilityLabel={`开关${props.label}`}
            onChange={toggleLimit}
          />
        </View>
      </View>

      {enabled() && (
        <>
          <View class="flex-row items-center gap-1.5">
            <UiNumberInput
              value={displayVal()}
              min={1}
              max={100000}
              step={unit() === "mbps" ? 1 : 64}
              placeholder="输入上限"
              disabled={props.disabled}
              accessibilityLabel={`${props.label}数值`}
              onChange={(v) => commitValue(v)}
              class="flex-1 min-w-[110px]"
            />
            <UiSelect
              value={unit()}
              disabled={props.disabled}
              accessibilityLabel={`${props.label}单位`}
              items={[
                { value: "kbps", title: "KB/s" },
                { value: "mbps", title: "MB/s" },
              ]}
              onChange={(v) => unit.set(v as BandwidthUnit)}
              class="w-[78px] h-[34px] shrink-0"
            />
          </View>

          <View class="flex-row items-center flex-wrap gap-1">
            {SPEED_PRESETS.map((preset) => {
              const active = () => props.bps === preset.bps;
              return (
                <UiButton
                  size="xs"
                  variant={active() ? "primary" : "secondary"}
                  label={preset.label}
                  disabled={props.disabled}
                  onPress={() => {
                    unit.set(preset.unit);
                    lastBps.set(preset.bps);
                    props.onChangeBps(preset.bps);
                  }}
                />
              );
            })}
          </View>
        </>
      )}
    </View>
  );
}

function ImpairmentInputCard(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  roundFn: (v: number) => number;
  presets: Array<{ label: string; value: number }>;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  return (
    <View class="flex-1 min-w-0 rounded-[11px] bg-black/[0.02] dark:bg-white/[0.03] border border-black/[0.05] dark:border-white/[0.06] p-2.5 flex-col gap-2">
      <View class="flex-row items-center justify-between gap-1.5 flex-wrap">
        <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
          {props.label}
        </Text>
        <View class="flex-row items-center gap-1">
          {props.presets.map((p) => (
            <UiButton
              size="xs"
              variant={props.value === p.value ? "primary" : "ghost"}
              label={p.label}
              disabled={props.disabled}
              onPress={() => props.onCommit(p.value)}
            />
          ))}
        </View>
      </View>

      <UiNumberInput
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        unit={props.unit}
        disabled={props.disabled}
        accessibilityLabel={`${props.label}数值`}
        onChange={(v) => {
          props.onCommit(props.roundFn(Math.min(props.max, Math.max(props.min, v ?? 0))));
        }}
        class="w-full"
      />
    </View>
  );
}

function ImpairmentSliderRow(props: {
  label: string;
  value: number;
  min: number;
  sliderMax: number;
  inputMax: number;
  step: number;
  inputStep: number;
  unit: string;
  readoutClass: string;
  formatReadout: (v: number) => string;
  roundFn: (v: number) => number;
  presets: Array<{ label: string; value: number }>;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const previewVal = signal<number | null>(null);
  const shown = () => previewVal() ?? props.value;

  return (
    <View class="rounded-[11px] bg-black/[0.02] dark:bg-white/[0.03] border border-black/[0.05] dark:border-white/[0.06] p-2.5 flex-col gap-1">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
          {props.label}
        </Text>
        <View class="flex-row items-center gap-1.5">
          {props.presets.map((p) => (
            <UiButton
              size="xs"
              variant={props.value === p.value ? "primary" : "ghost"}
              label={p.label}
              disabled={props.disabled}
              onPress={() => {
                previewVal.set(null);
                props.onCommit(p.value);
              }}
            />
          ))}
          <Text
            class={`text-[11.5px] font-semibold w-[56px] text-right ${props.readoutClass}`}
            style={TABULAR_NUMS_STYLE}
          >
            {props.formatReadout(shown())}
          </Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2.5">
        <View class="flex-1 min-w-0">
          <UiSlider
            value={props.value}
            min={props.min}
            max={props.sliderMax}
            step={props.step}
            disabled={props.disabled}
            accessibilityLabel={props.label}
            onPreview={(v) => previewVal.set(props.roundFn(v))}
            onChange={(v) => {
              previewVal.set(null);
              props.onCommit(props.roundFn(v));
            }}
          />
        </View>
        <UiNumberInput
          value={props.value}
          min={props.min}
          max={props.inputMax}
          step={props.inputStep}
          unit={props.unit}
          disabled={props.disabled}
          accessibilityLabel={`${props.label}数值`}
          onChange={(v) => {
            previewVal.set(null);
            props.onCommit(props.roundFn(Math.min(props.inputMax, Math.max(props.min, v ?? 0))));
          }}
          class="w-[134px] shrink-0"
        />
      </View>
    </View>
  );
}

function InlinePipeFields(props: {
  getPipe: () => DirectionalPipe;
  readOnly?: boolean;
  patchPipe: (fn: (draft: DirectionalPipe) => void) => void;
}) {
  const showAdvanced = signal(false);
  const dark = () => isDark();

  const applyImpairmentField = (fn: (c: PipeChannelSpec) => void) => {
    props.patchPipe((draft) => {
      const mode = draft.impairmentDirection;
      if (mode === "both" || mode === "inbound") fn(draft.inbound);
      if (mode === "both" || mode === "outbound") fn(draft.outbound);
    });
  };

  const imp = (): PipeChannelSpec => {
    const p = props.getPipe();
    return p.impairmentDirection === "outbound" ? p.outbound : p.inbound;
  };

  return (
    <View class="flex-col gap-2">
      {/* Access Control Action */}
      <View class="flex-row items-center justify-between gap-2.5 flex-wrap">
        <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
          访问控制
        </Text>
        <View class="flex-row items-center gap-2 flex-wrap">
          <AppleSegmented<"allow" | "block">
            size="sm"
            class="w-[220px]"
            value={props.getPipe().action}
            options={[
              { value: "allow", label: "允许并控流" },
              { value: "block", label: "拦截阻断" },
            ]}
            onChange={(act) => {
              if (!props.readOnly) props.patchPipe((d) => { d.action = act; });
            }}
          />
          {props.getPipe().action === "block" && (
            <AppleSegmented<BlockDirection>
              size="sm"
              class="w-[210px]"
              value={props.getPipe().blockDirection}
              options={[
                { value: "both", label: "双向拦截" },
                { value: "outbound", label: "仅出站" },
                { value: "inbound", label: "仅入站" },
              ]}
              onChange={(dir) => {
                if (!props.readOnly) props.patchPipe((d) => { d.blockDirection = dir; });
              }}
            />
          )}
        </View>
      </View>

      {props.getPipe().action === "allow" && (
        <>
          <UiSeparator />

          {/* Dual Independent Speed Limits (Side-by-Side 2 Columns) */}
          <View class="flex-col gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                上下行带宽限速
              </Text>
              <UiButton
                size="xs"
                variant={props.getPipe().syncSpeedLimits ? "primary" : "secondary"}
                icon={props.getPipe().syncSpeedLimits ? "lock" : "unlock"}
                label={props.getPipe().syncSpeedLimits ? "上下行已同步" : "同步锁: 关"}
                disabled={props.readOnly}
                onPress={() => {
                  props.patchPipe((d) => {
                    d.syncSpeedLimits = !d.syncSpeedLimits;
                    if (d.syncSpeedLimits) {
                      d.outbound.bandwidthBps = d.inbound.bandwidthBps;
                    }
                  });
                }}
              />
            </View>

            <View class="flex-row gap-2.5">
              <ChannelLimitRow
                label="下载限速 (Inbound)"
                directionIcon="arrowDown"
                bps={props.getPipe().inbound.bandwidthBps}
                defaultBps={5 * 1024 * 1024}
                disabled={props.readOnly}
                onChangeBps={(bps) => {
                  props.patchPipe((d) => {
                    d.inbound.bandwidthBps = bps;
                    if (d.syncSpeedLimits) {
                      d.outbound.bandwidthBps = bps;
                    }
                  });
                }}
              />

              <ChannelLimitRow
                label="上传限速 (Outbound)"
                directionIcon="arrowUp"
                bps={props.getPipe().outbound.bandwidthBps}
                defaultBps={1024 * 1024}
                disabled={props.readOnly}
                onChangeBps={(bps) => {
                  props.patchPipe((d) => {
                    d.outbound.bandwidthBps = bps;
                    if (d.syncSpeedLimits) {
                      d.inbound.bandwidthBps = bps;
                    }
                  });
                }}
              />
            </View>
          </View>

          <UiSeparator />

          {/* Impairment Controls */}
          <View class="flex-col gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[12px] font-medium text-[#515156] dark:text-[#98989D]">
                弱网与延迟丢包
              </Text>
              <AppleSegmented<ImpairmentDirection>
                size="sm"
                class="w-[196px]"
                value={props.getPipe().impairmentDirection}
                options={[
                  { value: "both", label: "双向" },
                  { value: "inbound", label: "仅下载" },
                  { value: "outbound", label: "仅上传" },
                ]}
                onChange={(dir) => {
                  if (!props.readOnly) props.patchPipe((d) => { d.impairmentDirection = dir; });
                }}
              />
            </View>

            <View class="flex-row gap-2.5">
              <ImpairmentInputCard
                label="固定延迟"
                value={imp().latencyMs}
                min={0}
                max={10000}
                step={10}
                unit="ms"
                roundFn={(v) => Math.round(v)}
                presets={[
                  { label: "0", value: 0 },
                  { label: "50ms", value: 50 },
                  { label: "150ms", value: 150 },
                  { label: "300ms", value: 300 },
                ]}
                disabled={props.readOnly}
                onCommit={(val) => applyImpairmentField((c) => { c.latencyMs = val; })}
              />

              <ImpairmentInputCard
                label="随机抖动 (±)"
                value={imp().jitterMs}
                min={0}
                max={5000}
                step={5}
                unit="ms"
                roundFn={(v) => Math.round(v)}
                presets={[
                  { label: "0", value: 0 },
                  { label: "15ms", value: 15 },
                  { label: "50ms", value: 50 },
                ]}
                disabled={props.readOnly}
                onCommit={(val) => applyImpairmentField((c) => { c.jitterMs = val; })}
              />
            </View>

            <ImpairmentSliderRow
              label="均匀丢包率"
              value={imp().lossPct}
              min={0}
              sliderMax={100}
              inputMax={100}
              step={0.5}
              inputStep={0.5}
              unit="%"
              readoutClass="text-[#C92A22] dark:text-[#FF6961]"
              formatReadout={(v) => `${v.toFixed(1)}%`}
              roundFn={(v) => Math.round(v * 10) / 10}
              presets={[
                { label: "0%", value: 0 },
                { label: "1%", value: 1 },
                { label: "5%", value: 5 },
                { label: "10%", value: 10 },
              ]}
              disabled={props.readOnly}
              onCommit={(val) => applyImpairmentField((c) => { c.lossPct = val; })}
            />
          </View>

          {/* Collapsible Advanced Weak-Net Controls (max 2 columns per row) */}
          <View class="rounded-[11px] bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.07] overflow-hidden">
            <View
              role="button"
              accessible
              accessibilityLabel="展开高级弱网与队列参数"
              onPress={() => showAdvanced.update((v) => !v)}
              class="px-3 py-2 flex-row items-center justify-between hover:bg-black/[0.03] dark:hover:bg-white/[0.05]"
            >
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Icon
                  name={showAdvanced() ? "chevronDown" : "chevronRight"}
                  size={13}
                  color={dark() ? "#AEAEB2" : "#515156"}
                />
                <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                  高级弱网（突发丢包 / 缓冲 / 乱序 / 重复包）
                </Text>
              </View>
              {(imp().burstLoss.enabled || imp().outOfOrderPct > 0 || imp().duplicatePct > 0) && (
                <UiBadge label="已启用" tone="warning" />
              )}
            </View>

            {showAdvanced() && (
              <View class="px-3 pb-3 pt-2 flex-col gap-2.5 border-t border-black/[0.05] dark:border-white/[0.06]">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                    <Text class="text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      突发丢包
                    </Text>
                    <UiHelpPopover
                      title="突发丢包 (Gilbert-Elliott)"
                      content="采用两态马尔可夫模型，模拟真实 Wi-Fi 连续突发丢包与周期性卡顿。"
                    />
                  </View>
                  <UiSwitch
                    checked={imp().burstLoss.enabled}
                    disabled={props.readOnly}
                    accessibilityLabel="启用突发丢包"
                    onChange={(checked) =>
                      applyImpairmentField((c) => {
                        c.burstLoss.enabled = checked;
                      })
                    }
                  />
                </View>

                {imp().burstLoss.enabled && (
                  <View class="flex-row items-center gap-2.5">
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">突发内丢包 (%)</Text>
                      <UiNumberInput
                        value={imp().burstLoss.burstLossPct}
                        min={0}
                        max={100}
                        step={5}
                        unit="%"
                        disabled={props.readOnly}
                        onChange={(v) =>
                          applyImpairmentField((c) => {
                            c.burstLoss.burstLossPct = Math.min(100, Math.max(0, v ?? 0));
                          })
                        }
                      />
                    </View>
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">周期卡顿间隔 (ms)</Text>
                      <UiNumberInput
                        value={imp().burstLoss.periodicStallEveryMs}
                        min={0}
                        max={60000}
                        step={500}
                        unit="ms"
                        disabled={props.readOnly}
                        onChange={(v) =>
                          applyImpairmentField((c) => {
                            c.burstLoss.periodicStallEveryMs = Math.max(0, Math.round(v ?? 0));
                          })
                        }
                      />
                    </View>
                  </View>
                )}

                <View class="flex-row items-center gap-2.5">
                  <View class="flex-1 min-w-0 gap-1">
                    <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">队列缓冲 (KB)</Text>
                    <UiNumberInput
                      value={Math.round(imp().bufferBytes / 1024)}
                      min={16}
                      max={8192}
                      step={32}
                      unit="KB"
                      disabled={props.readOnly}
                      onChange={(v) =>
                        props.patchPipe((d) => {
                          const bytes = Math.max(16, Math.round(v ?? 150)) * 1024;
                          d.inbound.bufferBytes = bytes;
                          d.outbound.bufferBytes = bytes;
                        })
                      }
                    />
                  </View>
                  <View class="flex-1 min-w-0 gap-1">
                    <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">包乱序率 (%)</Text>
                    <UiNumberInput
                      value={imp().outOfOrderPct}
                      min={0}
                      max={100}
                      step={1}
                      unit="%"
                      disabled={props.readOnly}
                      onChange={(v) =>
                        applyImpairmentField((c) => {
                          c.outOfOrderPct = Math.min(100, Math.max(0, v ?? 0));
                        })
                      }
                    />
                  </View>
                  <View class="flex-1 min-w-0 gap-1">
                    <Text class="text-[11px] text-[#5C5C62] dark:text-[#98989D]">重复包 (%)</Text>
                    <UiNumberInput
                      value={imp().duplicatePct}
                      min={0}
                      max={100}
                      step={1}
                      unit="%"
                      disabled={props.readOnly}
                      onChange={(v) =>
                        applyImpairmentField((c) => {
                          c.duplicatePct = Math.min(100, Math.max(0, v ?? 0));
                        })
                      }
                    />
                  </View>
                </View>
              </View>
            )}
          </View>
        </>
      )}
    </View>
  );
}

export function PipelineEditor(props: {
  pipe: DirectionalPipe;
  onChangePipe: (next: DirectionalPipe) => void;
  readOnly?: boolean;
}) {
  const patchPipe = (fn: (draft: DirectionalPipe) => void) => {
    const next = cloneDirectionalPipe(props.pipe);
    fn(next);
    props.onChangePipe(next);
  };

  return (
    <InlinePipeFields
      getPipe={() => props.pipe}
      readOnly={props.readOnly}
      patchPipe={patchPipe}
    />
  );
}
