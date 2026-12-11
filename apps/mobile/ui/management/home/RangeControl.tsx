import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { SpaceTheme } from "../controls";
import { RADIUS } from "../../radius";

export function RangeControl({ token, label, value, unit, min, max, step, enabled, commit, testID, commitOnRelease, compact }: {
  token: SpaceTheme["token"]; label: string; value: number; unit: string; min: number; max: number; step: number;
  enabled: boolean; commit: (value: number) => void;
  testID: string; commitOnRelease?: boolean; compact?: boolean;
}) {
  const [preview, setPreview] = useState<number>();
  const current = preview ?? value;
  const length = useRef(1);
  const draft = useRef(value);
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next / step) * step));
  function valueAt(x: number) {
    return clamp(min + (max - min) * (x / length.current));
  }
  function update(x: number) {
    const next = valueAt(x);
    if (next === draft.current) return;
    draft.current = next;
    setPreview(next);
    if (!commitOnRelease) commit(next);
  }
  const fill = `${Math.min(100, Math.max(0, (current - min) * 100 / (max - min)))}%` as const;
  return (
    <View style={compact ? styles.inline : undefined}>
      <View style={[styles.row, compact && styles.inlineLabel]}>
        <Text numberOfLines={compact ? 1 : undefined}
          style={[{ color: token("foreground") }, compact && styles.inlineTitle]}>{label}</Text>
        <Text style={{ color: token("muted-foreground") }}>{current}{unit}</Text>
      </View>
      <View testID={testID} accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityState={{ disabled: !enabled }}
        accessibilityValue={{ min, max, now: current }} accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={event => { if (enabled) commit(clamp(current + (event.nativeEvent.actionName === "increment" ? step : -step))); }}
        onLayout={event => { length.current = event.nativeEvent.layout.width; }}
        onStartShouldSetResponder={() => enabled} onResponderTerminationRequest={() => false}
        onResponderGrant={event => {
          draft.current = value;
          update(event.nativeEvent.locationX);
          return true;
        }}
        onResponderMove={event => update(event.nativeEvent.locationX)}
        onResponderRelease={event => {
          setPreview(undefined);
          if (commitOnRelease && enabled) commit(valueAt(event.nativeEvent.locationX));
        }} onResponderTerminate={() => setPreview(undefined)}
        style={[styles.range, compact && styles.inlineRange, { opacity: enabled ? 1 : 0.5 }]}>
        <View pointerEvents="none" style={[styles.track, { backgroundColor: token("border") }]}>
          <View style={[styles.track, { backgroundColor: token("primary"), width: fill }]} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  inline: { flexDirection: "row", alignItems: "center", gap: 8 },
  inlineLabel: { flexShrink: 1, minWidth: 0 },
  inlineTitle: { flexShrink: 1 },
  inlineRange: { flex: 1, minWidth: 60 },
  range: { height: 44, justifyContent: "center" },
  track: { height: 6, borderRadius: RADIUS.pill },
});
