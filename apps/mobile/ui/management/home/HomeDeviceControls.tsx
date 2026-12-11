import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ApplianceActionTrigger, ApplianceControlPrimitive, ChoiceControlPrimitive, HomeAppliance, ModeBarCapability, ResolvedApplianceCardView, ToggleControlPrimitive } from "@lulu/home-devices";
import { Action, type SpaceTheme, Toggle } from "../controls";
import { RangeControl } from "./RangeControl";

type Send = (id: string, domain: string, service: string, data?: Record<string, unknown>) => void;

function lightBrightness(send: Send, entityId: string, percent: number) {
  send(entityId, "light", "turn_on", { brightness: Math.max(1, Math.min(255, Math.round(percent * 255 / 100))) });
}

function choose(send: Send, control: ChoiceControlPrimitive | ModeBarCapability, value: string) {
  const parameter = control.parameterKey === "percentage" || control.service === "set_percentage" ? Number(value) : value;
  send(control.entityId, control.domain, control.service, { [control.parameterKey]: parameter });
}

function toggle(send: Send, control: Omit<ToggleControlPrimitive, "kind" | "role">, value: boolean) {
  const service = value ? control.serviceOn ?? "turn_on" : control.serviceOff ?? "turn_off";
  send(control.entityId, control.domain, service, value ? control.serviceDataOn : control.serviceDataOff);
}

export function HomeCardControls({ id, card, token, labels, disabled, send, open, edit }: Pick<SpaceTheme, "token" | "labels"> & {
  id: string; card: ResolvedApplianceCardView; disabled: boolean; send: Send; open: () => void; edit: () => void;
}) {
  const { climateBody, lightBody, cameraBody, cycleBody, vacuumBody, multiGangChannels, quickActions } = card;
  const thermostat = climateBody?.thermostat;
  const swing = climateBody?.showSwingToggle ? climateBody.swingToggle : undefined;
  const actions = [...(cycleBody?.actions ?? []), ...(vacuumBody?.actions ?? []), ...(quickActions ?? [])];
  const modes = [climateBody?.showModeBar ? climateBody.modeBar : undefined, climateBody?.showFanLevel ? climateBody.fanControl : undefined];
  const toggles = [...(multiGangChannels ?? []), ...(cameraBody?.featureToggles ?? []), ...(swing ? [swing] : [])];
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const stageReadout = cycleBody?.primaryReadout;
  if (!climateBody && !lightBody && !cameraBody && !cycleBody && !vacuumBody && !multiGangChannels?.length && !quickActions?.length) return null;

  function adjust(value: number) {
    if (!thermostat) return;
    const temperature = Math.max(thermostat.minTemp, Math.min(thermostat.maxTemp,
      Math.round(value / thermostat.step) * thermostat.step));
    const climate = thermostat.domain === "climate";
    const parameterKey = climate ? "temperature" : "value";
    send(thermostat.entityId, thermostat.domain, climate ? "set_temperature" : "set_value",
      { [parameterKey]: temperature });
  }

  function trigger(action: ApplianceActionTrigger) {
    send(action.entityId, action.domain, action.service, action.serviceData);
  }

  return <View style={styles.cardBody}>
    {lightBody ? <RangeControl compact commitOnRelease token={token} label={labels.brightness} unit="%"
      testID={`home-card-brightness-${id}`} value={lightBody.brightnessPercent} min={1} max={100} step={1}
      enabled={!disabled && lightBody.controllable} commit={value => lightBrightness(send, lightBody.entityId, value)} /> : null}
    {stageReadout ? <Text style={{ color: foreground }}>{`${stageReadout.value} · ${stageReadout.caption}`}</Text> : null}
    {cameraBody ? <Pressable testID={`home-card-camera-${id}`} accessibilityRole="button" onPress={open} onLongPress={edit}
      style={styles.cameraCard}>
      <Text numberOfLines={1} style={{ color: muted }}>{[cameraBody.statusPillText, cameraBody.resolutionBadge, cameraBody.storageBadge].filter(Boolean).join(" · ")}</Text>
      <Text numberOfLines={1} style={{ color: muted }}>{cameraBody.footnoteText}</Text>
    </Pressable> : null}
    {cycleBody?.stages.length ? <Text numberOfLines={1} style={{ color: muted }}>
      {cycleBody.stages.map(stage => <Text key={stage.label} style={{ color: stage.state === "current" ? token("primary") : muted }}>
        {stage.label + "  "}
      </Text>)}
    </Text> : null}
    {vacuumBody?.consumables.length ? <Text numberOfLines={1} style={{ color: muted }}>
      {vacuumBody.consumables.map(component => `${component.label} ${component.percent}%`).join(" · ")}
    </Text> : null}
    {thermostat || actions.length || toggles.length || modes.some(Boolean) || lightBody?.colorTempPresets.length ? (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardActions} keyboardShouldPersistTaps="handled">
        {thermostat ? <>
          <View style={styles.stepButton}><Action compact token={token} label="−"
            disabled={disabled || !thermostat.controllable || thermostat.targetTemp <= thermostat.minTemp}
            onPress={() => adjust(thermostat.targetTemp - thermostat.step)} /></View>
          <Text style={{ color: foreground }}>{thermostat.readoutText}</Text>
          <View style={styles.stepButton}><Action compact token={token} label="+"
            disabled={disabled || !thermostat.controllable || thermostat.targetTemp >= thermostat.maxTemp}
            onPress={() => adjust(thermostat.targetTemp + thermostat.step)} /></View>
        </> : null}
        {modes.flatMap((control, index) => control ? control.options.slice(0, 4).map(option => <Action
          key={`${index}-${option.value}`} compact token={token} label={option.label} disabled={disabled || !control.controllable}
          selected={("currentValue" in control ? control.currentValue : control.currentMode) === option.value}
          onPress={() => choose(send, control, option.value)} />) : [])}
        {lightBody?.colorTempPresets.map(kelvin => <Action key={kelvin} compact token={token} label={`${kelvin} K`}
          disabled={disabled || !lightBody.controllable} selected={Math.abs((lightBody.activeColorTempKelvin ?? 4000) - kelvin) < 400}
          onPress={() => send(lightBody.entityId, "light", "turn_on", { color_temp_kelvin: kelvin })} />)}
        {toggles.map(control => <Action key={control.id} compact token={token} role="switch" label={control.label}
          disabled={disabled || !control.controllable} checked={control.isOn}
          onPress={() => toggle(send, control, !control.isOn)} />)}
        {actions.map(action => <Action key={action.id} compact token={token} label={action.label} disabled={disabled} onPress={() => trigger(action)} />)}
      </ScrollView>
    ) : null}
  </View>;
}

export function DeviceControls({ appliance, token, labels, send, disabled }: SpaceTheme & {
  appliance: HomeAppliance; disabled: boolean; send: Send;
}) {
  const { capabilities } = appliance;
  const controls: ApplianceControlPrimitive[] = capabilities.controls ?? [
    ...(capabilities.power ? [{ ...capabilities.power, id: "power", kind: "toggle" as const, label: labels.powerOn }] : []),
    ...(capabilities.multiGang?.channels.map(channel => ({ ...channel, kind: "toggle" as const })) ?? []),
    ...(capabilities.actions?.map(action => ({ ...action, kind: "action" as const })) ?? []),
  ];
  const dimmer = capabilities.dimmer;
  const colorRange = dimmer?.colorTempRange;
  const color = token("foreground");
  const muted = token("muted-foreground");
  function setRange(control: Extract<ApplianceControlPrimitive, { kind: "range" }>, value: number) {
    const step = control.step > 0 ? control.step : 1;
    const clamped = Math.max(control.min, Math.min(control.max, Math.round(value / step) * step));
    if (control.domain === "light" && (control.id === "brightness" || control.parameterKey === "brightness_pct")) {
      lightBrightness(send, control.entityId, clamped);
    } else if (control.domain === "light" && (control.id === "color_temp" || control.parameterKey === "color_temp_kelvin")) {
      send(control.entityId, "light", "turn_on", { color_temp_kelvin: Math.round(clamped) });
    } else {
      send(control.entityId, control.domain, control.service, { [control.parameterKey]: clamped });
    }
  }
  return <>
    {controls.map(control => {
      switch (control.kind) {
        case "toggle": return <View key={control.id} style={styles.row}>
          <Text style={{ color }}>{control.label}</Text>
          <Toggle token={token} accessibilityLabel={control.label} disabled={disabled || !control.controllable} value={control.isOn}
            onValueChange={value => toggle(send, control, value)} />
        </View>;
        case "range": return <RangeControl key={control.id} testID={`home-range-${control.id}`}
          {...{ token }} label={control.label} value={control.value} unit={control.unit || ""}
          min={control.min} max={control.max} step={control.step > 0 ? control.step : 1}
          enabled={!disabled && control.controllable} commitOnRelease commit={value => setRange(control, value)} />;
        case "choice": return <View key={control.id} style={styles.page}>
          <Text style={{ color }}>{control.label}</Text>
          <View style={styles.actions}>{control.options.map(option => <Action key={option.value} token={token} label={option.label}
            selected={control.currentValue === option.value} disabled={disabled || !control.controllable}
            onPress={() => choose(send, control, option.value)} />)}</View>
        </View>;
        case "metric": return <Text key={control.id} style={{ color: muted }}>{`${control.label} ${control.value}`}</Text>;
        case "action": return <Action key={control.id} token={token} label={control.label} disabled={disabled}
          onPress={() => send(control.entityId, control.domain, control.service, control.serviceData)} />;
      }
    })}
    {dimmer && colorRange ? <View style={styles.page}>
      <View style={styles.actions}>{[2700, 4000, 5000, 6500].map(kelvin => <Action key={kelvin} token={token}
        testID={`home-color-preset-${kelvin}`} label={`${kelvin} K`} disabled={disabled || !dimmer.controllable}
        selected={dimmer.colorTempKelvin !== undefined && Math.abs(dimmer.colorTempKelvin - kelvin) < 400}
        onPress={() => send(dimmer.entityId, "light", "turn_on", { color_temp_kelvin: kelvin })} />)}</View>
      {dimmer.colorTempKelvin === undefined ? <RangeControl token={token} label={labels.colorTemperature}
        testID="home-range-color_temp" value={Math.max(colorRange[0], Math.min(colorRange[1], 4000))}
        unit="K" min={colorRange[0]} max={colorRange[1]} step={100} enabled={!disabled && dimmer.controllable}
        commitOnRelease commit={kelvin => send(dimmer.entityId, "light", "turn_on", { color_temp_kelvin: kelvin })} /> : null}
    </View> : null}
    {capabilities.telemetry.map(metric => <Text key={`${metric.sourceDeviceId ?? ""}/${metric.key}`} style={{ color: muted }}>{`${metric.label} ${metric.value}`}</Text>)}
  </>;
}

const styles = StyleSheet.create({
  page: { gap: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardBody: { gap: 4, minWidth: 0 },
  cardActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  cameraCard: { minHeight: 44, justifyContent: "center" },
  stepButton: { width: 44 },
});
