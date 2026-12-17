import { TEXT } from "../../font";
import { useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import {
  UNDERCOVER_MAX_UNDERCOVER_COUNT,
  UNDERCOVER_PHASE_LABELS,
  type UndercoverCommand,
  type UndercoverPublicState,
  type UndercoverRulesConfig,
} from "../../../shared/plugin-public/undercover";
import { Action, Toggle } from "../controls";
import type { PluginSettingsProps } from "./types";

export type UndercoverUi = {
  token: PluginSettingsProps["token"];
  language: PluginSettingsProps["language"];
  busy?: boolean;
  send: (command: UndercoverCommand) => Promise<unknown>;
};

const PLAYER_PRESETS = [4, 6, 8, 10, 12] as const;

function maxCampCount(playerCount: number): number {
  return Math.max(1, Math.ceil(playerCount / 2) - 1);
}

/** 人数变化时把阵营人数收敛到仍能通过“平民严格多于卧底阵营”的组合。 */
export function clampCamp(
  rules: UndercoverRulesConfig,
  playerCount: number,
): Pick<UndercoverRulesConfig, "playerCount" | "undercoverCount" | "blankCount"> {
  const players = Math.max(4, Math.min(12, playerCount));
  const maxCamp = maxCampCount(players);
  const blankCount = Math.min(rules.blankCount, Math.max(0, maxCamp - rules.undercoverCount));
  const undercoverCount = Math.max(1, Math.min(rules.undercoverCount, maxCamp - blankCount));
  return { playerCount: players, undercoverCount, blankCount };
}

export function UndercoverSettings({ plugin, run, busy, token, language }: PluginSettingsProps) {
  const state = plugin.state as unknown as Partial<UndercoverPublicState>;
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const send = (command: UndercoverCommand) => run({
    type: "command",
    command: state.stageInputId ? { ...command, stageInputId: state.stageInputId } : command,
  });
  const phase = state.phase;
  const canConfigure = phase === "idle" || phase === "lobby";
  const inMatch = phase !== undefined && phase !== "idle" && phase !== "lobby" && phase !== "game_over";

  function openLobby() {
    if (inMatch || state.hostPaused) {
      Alert.alert(
        local("结束当前对局并返回大厅？", "End the current match and return to the lobby?"),
        local("当前轮次与投票进度会被清空，昵称与扫码座位保留。", "Current rounds and ballots are cleared; nicknames and claimed seats stay."),
        [
          { text: local("取消", "Cancel"), style: "cancel" },
          { text: local("返回大厅", "Back to lobby"), style: "destructive", onPress: () => void send({ type: "abort_match_to_lobby" }) },
        ],
      );
    } else {
      void send({ type: "open_lobby" });
    }
  }

  return <View style={styles.sections}>
    <View style={styles.group}>
      <Text testID="plugin-slot-settings" style={[styles.title, { color: token("foreground") }]}>
        {phase ? UNDERCOVER_PHASE_LABELS[phase][language] : local("对局", "Match")}
      </Text>
      <View style={styles.actions}>
        <Action testID="undercover-open-lobby" token={token} label={local("进入大厅", "Open lobby")} primary
          disabled={busy || !plugin.enabled} onPress={openLobby} />
        {inMatch && state.hostPaused ? <Action token={token} label={local("继续主持", "Resume hosting")}
          disabled={busy || !plugin.enabled} onPress={() => void run({ type: "resumeStage" })} /> : null}
      </View>
      {state.rules ? <UndercoverBoard rules={state.rules} {...{ token, language, send }} busy={busy || !canConfigure || !plugin.enabled} /> : null}
    </View>
    {state.rules ? <View style={[styles.group, styles.divider, { borderColor: token("border") }]}>
      <UndercoverRules rules={state.rules} {...{ token, language, send }} busy={busy || !canConfigure || !plugin.enabled} />
    </View> : null}
  </View>;
}

export function UndercoverBoard({ rules, token, language, busy, send }: UndercoverUi & { rules: UndercoverRulesConfig }) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const color = token("foreground");
  const patchPlayers = (playerCount: number) => {
    void send({ type: "update_rules", patch: clampCamp(rules, playerCount) });
  };
  const civilians = rules.playerCount - rules.undercoverCount - rules.blankCount;
  return <>
    <Text accessibilityRole="header" style={[styles.title, { color }]}>{`${local("人数", "Players")} · ${rules.playerCount}`}</Text>
    <View style={styles.actions}>
      {PLAYER_PRESETS.map(count => <Action token={token} key={count} testID={`undercover-players-${count}`}
        label={`${count}`} disabled={busy} selected={rules.playerCount === count} onPress={() => patchPlayers(count)} />)}
      <Action token={token} label="−" disabled={busy || rules.playerCount <= 4} onPress={() => patchPlayers(rules.playerCount - 1)} />
      <Action token={token} label="+" disabled={busy || rules.playerCount >= 12} onPress={() => patchPlayers(rules.playerCount + 1)} />
    </View>
    <Text style={{ color }}>{`${local("平民", "Civilians")} ${civilians} · ${local("卧底", "Undercover")} ${rules.undercoverCount} · ${local("白板", "Blank")} ${rules.blankCount}`}</Text>
  </>;
}

export function UndercoverRules({ rules, token, language, busy, send }: UndercoverUi & { rules: UndercoverRulesConfig }) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const color = token("foreground");
  const [details, setDetails] = useState(false);
  const update = (patch: Partial<UndercoverRulesConfig>) => void send({ type: "update_rules", patch });
  const maxCamp = maxCampCount(rules.playerCount);
  const camp = rules.undercoverCount + rules.blankCount;
  const canAddCamp = camp < maxCamp;
  return <>
    <Text accessibilityRole="header" style={[styles.title, { color }]}>{local("规则", "Rules")}</Text>
    <View style={styles.actions}>
      <Action token={token} testID="undercover-surface-on_device" label={local("本机发词", "On-device words")}
        selected={rules.surfaceMode === "on_device"} disabled={busy} onPress={() => update({ surfaceMode: "on_device" })} />
      <Action token={token} testID="undercover-surface-lan_companion" label={local("扫码发词", "Phones via LAN")}
        selected={rules.surfaceMode === "lan_companion"} disabled={busy} onPress={() => update({ surfaceMode: "lan_companion" })} />
    </View>
    <View style={styles.row}>
      <Text style={[styles.fill, { color }]}>{`${rules.speechSeconds}s · ${rules.wordLocale === "zh-CN" ? local("中文词库", "Chinese deck") : local("英文词库", "English deck")}`}</Text>
      <Action token={token} label={details ? local("收起细则", "Hide details") : local("更多细则", "More details")} onPress={() => setDetails(open => !open)} />
    </View>
    {details ? <>
      <View style={styles.actions}>
        <Action token={token} label={local("中文词库", "Chinese deck")} selected={rules.wordLocale === "zh-CN"} disabled={busy} onPress={() => update({ wordLocale: "zh-CN" })} />
        <Action token={token} label={local("英文词库", "English deck")} selected={rules.wordLocale === "en-US"} disabled={busy} onPress={() => update({ wordLocale: "en-US" })} />
      </View>
      <View style={styles.row}>
        <Text style={[styles.fill, { color }]}>{`${local("发言时长", "Speech time")} ${rules.speechSeconds}s`}</Text>
        <Action token={token} label="−" disabled={busy || rules.speechSeconds <= 15} onPress={() => update({ speechSeconds: Math.max(15, rules.speechSeconds - 5) })} />
        <Action token={token} label="+" disabled={busy || rules.speechSeconds >= 90} onPress={() => update({ speechSeconds: Math.min(90, rules.speechSeconds + 5) })} />
      </View>
      <View style={styles.row}>
        <Text style={[styles.fill, { color }]}>{`${local("卧底人数", "Undercover count")} ${rules.undercoverCount}`}</Text>
        <Action token={token} label="−" disabled={busy || rules.undercoverCount <= 1} onPress={() => update({ undercoverCount: rules.undercoverCount - 1 })} />
        <Action token={token} label="+" disabled={busy || !canAddCamp || rules.undercoverCount >= UNDERCOVER_MAX_UNDERCOVER_COUNT} onPress={() => update({ undercoverCount: rules.undercoverCount + 1 })} />
      </View>
      <View style={styles.row}>
        <Text style={[styles.fill, { color }]}>{local("加入 1 名白板", "Add one blank player")}</Text>
        <Toggle token={token} accessibilityLabel={local("加入 1 名白板", "Add one blank player")}
          value={rules.blankCount === 1} disabled={busy || (rules.blankCount === 0 && !canAddCamp)}
          onValueChange={value => update({ blankCount: value ? 1 : 0 })} />
      </View>
    </> : null}
  </>;
}

const styles = StyleSheet.create({
  sections: { gap: 12 },
  group: { gap: 8 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  title: { ...TEXT.sectionTitle }, fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
