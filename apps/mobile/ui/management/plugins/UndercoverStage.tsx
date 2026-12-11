import { LANDSCAPE, LANDSCAPE_BOTH } from "../../orientation";
import { TEXT } from "../../font";
import { Canvas, Path, Skia } from "@shopify/react-native-skia";
import { useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  UNDERCOVER_PHASE_LABELS,
  UNDERCOVER_PLUGIN_ID,
  type UndercoverPublicState,
} from "../../../shared/plugin-public/undercover";
import { encodeQrMatrix } from "./qr-matrix";
import { describeHostError, type BusinessClient } from "../../client";
import { createSkiaPath } from "../../face/skia-path";
import type { PluginStageAdapter, PluginStageAdapterContext, PluginStageSlots } from "../../stage/plugin-stage-adapter";
import { Action, Field } from "../controls";
import { Dealing, GameOver, RoundIntro, Speaking, VoteReveal, Voting, type GameView, type StageCommand } from "./UndercoverPlay";
import { UndercoverRules } from "./UndercoverSettings";
import { RADIUS } from "../../radius";

export function useUndercoverStageSlots({ plugin, stage, token, language, client, onSettings }: PluginStageAdapterContext): PluginStageSlots {
  const state = plugin.state as unknown as UndercoverPublicState;
  const failure = plugin.lastError;
  const [menu, setMenu] = useState<"menu" | "companion" | "diagnostic">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const diagnostic = error || (failure ? `[stage=${failure.stage}${failure.code === undefined ? "" : ` code=${failure.code}`}] ${failure.reason}` : "");
  const voice = state.voiceStatus;
  const voiceLabel = voice.mutedByHost ? local("已静音", "Muted")
    : voice.degradedToSubtitles ? local("字幕", "Subtitles")
      : voice.speaking ? local("播报中", "Speaking") : local("语音", "Voice");
  const showVoice = state.phase !== "idle" && state.phase !== "lobby";
  const phaseKey = `${state.round}/${state.phase}`;
  const stageInputId = state.stageInputId;

  const send = async (command: StageCommand) => {
    if (!stageInputId) return false;
    const privacy = command.type === "set_deal_reveal";
    if (!privacy) setBusy(true);
    setError("");
    try {
      const result = await client.pluginControl({ id: UNDERCOVER_PLUGIN_ID, type: "command", command: { ...command, stageInputId } });
      if (!privacy) setBusy(false);
      return result;
    } catch (failure) {
      const matchAction = command.type === "abort_match_to_lobby" || command.type === "exit_to_idle";
      if (matchAction || !String(failure).includes("ERR_UNDERCOVER_STALE_INPUT")) setError(describeHostError(failure));
      if (!privacy) setBusy(false);
      return false;
    }
  };

  const foreground = token("stage-fg");
  const surface = { backgroundColor: token("stage-tile"), borderColor: token("stage-pill-border") };
  const game: GameView = { token, state, language, send, busy };
  const stageCaption = UNDERCOVER_PHASE_LABELS[state.phase][language];
  const inMatch = state.phase !== "idle" && state.phase !== "lobby" && state.phase !== "game_over";
  const closeMenu = () => setMenu(undefined);

  function confirmMatchExit(toLobby: boolean) {
    Alert.alert(
      toLobby ? local("终止本局并返回大厅？", "Abort this match?") : local("退出谁是卧底并结束对局？", "Quit Undercover?"),
      toLobby
        ? local("当前轮次与投票进度会被清空，昵称与扫码座位保留。", "Current rounds and ballots are cleared; nicknames and claimed seats stay.")
        : local("结束对局并释放桌面舞台。", "The match ends and the stage is released."),
      [
        { text: local("取消", "Cancel"), style: "cancel" },
        {
          text: toLobby ? local("终止本局", "Abort match") : local("退出谁是卧底", "Quit Undercover"),
          style: "destructive",
          onPress: () => {
            void send({ type: toLobby ? "abort_match_to_lobby" : "exit_to_idle" })
              .then(result => { if (result !== false) closeMenu(); });
          },
        },
      ],
    );
  }

  const capsule = <>
    <Pressable accessibilityRole="button" accessibilityHint={local("打开舞台控制", "Open stage controls")}
      testID="undercover-stage-controls" onPress={() => setMenu("menu")}
      style={[styles.capsule, surface]}>
      <Text numberOfLines={1} style={{ color: foreground, fontWeight: "500" }}>
        {`${stageCaption}${state.round ? ` · ${local("第", "Round")} ${state.round}` : ""}${showVoice ? ` · ${voiceLabel}` : ""}`}
      </Text>
      {state.lastHostSpeech ? <Text numberOfLines={1} style={{ color: token("stage-muted") }}>{state.lastHostSpeech}</Text> : null}
    </Pressable>
    {diagnostic ? <Action token={token} testID="undercover-stage-error-btn" label={local("异常详情", "Error details")}
      onPress={() => setMenu("diagnostic")} /> : null}
    <Modal visible={!!menu} transparent supportedOrientations={LANDSCAPE} onRequestClose={closeMenu}>
      <View style={[styles.overlay, { backgroundColor: token("backdrop") }]}>
        <View accessibilityViewIsModal style={[styles.controls, surface]}>
          <ScrollView contentContainerStyle={styles.controlContent} keyboardShouldPersistTaps="handled">
            {menu === "companion" ? <LanRoom {...game} client={client} />
              : menu === "diagnostic" ? <Text selectable accessibilityLiveRegion="polite" style={{ color: foreground }}>{diagnostic}</Text>
                : <>
                  <Text accessibilityRole="header" style={[styles.title, { color: foreground }]}>{local("舞台控制", "Stage controls")}</Text>
                  <View style={styles.row}>
                    {inMatch ? <Action token={token} label={local("暂停主持", "Pause hosting")} disabled={busy}
                      onPress={() => void send({ type: "set_paused", paused: true })} /> : null}
                    <Action token={token} label={voice.mutedByHost ? local("开启语音", "Unmute") : local("静音", "Mute")}
                      onPress={() => void send({ type: "set_host_voice_muted", muted: !voice.mutedByHost })} />
                    <Action token={token} label={local("重播", "Replay voice")} disabled={!(voice.lastSpokenText || state.lastHostSpeech) || busy}
                      onPress={() => void send({ type: "replay_last_speech" })} />
                    <Action token={token} label={local("设置", "Settings")} onPress={() => { closeMenu(); onSettings(); }} />
                    {state.rules.surfaceMode === "lan_companion" ? <Action token={token} label={local("扫码房间", "Companion room")}
                      onPress={() => setMenu("companion")} /> : null}
                    {state.phase !== "lobby" ? <Action token={token} label={local("终止本局", "Abort match")} disabled={busy}
                      onPress={() => confirmMatchExit(true)} /> : null}
                    <Action token={token} testID="undercover-quit-stage" label={local("退出谁是卧底", "Quit Undercover")} disabled={busy}
                      onPress={() => confirmMatchExit(false)} />
                  </View>
                </>}
            {error && menu !== "diagnostic" ? <Text accessibilityLiveRegion="polite" selectable style={{ color: foreground }}>{error}</Text> : null}
            <View style={styles.row}><Action token={token} label={local("关闭", "Close")} onPress={closeMenu} /></View>
          </ScrollView>
        </View>
      </View>
    </Modal>
    {error ? <Text selectable accessibilityLiveRegion="polite" style={[styles.capsuleError, { color: foreground }]}>{error}</Text> : null}
  </>;

  const canvas = <View style={styles.fill}>
    <ScrollView style={[styles.canvas, surface]} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <StagePhase key={phaseKey} {...game} client={client} />
    </ScrollView>
  </View>;

  return { capsule, companion: null, canvas, drawer: null };
}

export const undercoverStageAdapter: PluginStageAdapter = {
  pluginId: UNDERCOVER_PLUGIN_ID,
  rootTestID: "undercover-stage",
  useSlots: useUndercoverStageSlots,
};

function StagePhase(props: GameView & { client: BusinessClient }) {
  const { state, token, language, send, busy, client } = props;
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  switch (state.phase) {
    case "lobby":
      return <Lobby {...props} />;
    case "dealing":
      return <Dealing {...props} />;
    case "round_intro":
      return <RoundIntro {...props} />;
    case "speaking":
      return <Speaking {...props} />;
    case "voting":
      return <Voting {...props} />;
    case "vote_reveal":
      return <VoteReveal {...props} />;
    case "game_over":
      return <GameOver {...props} />;
    default:
      return <Text style={{ color: token("stage-fg") }}>{local("待机", "Standby")}</Text>;
  }
}

function Lobby({ state, token, language, send, busy, client }: GameView & { client: BusinessClient }) {
  const [edit, setEdit] = useState<number | null>(null);
  const [name, setName] = useState("");
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const color = token("stage-fg");
  return <>
    <View style={styles.row}>
      <Text accessibilityRole="header" style={[styles.title, { color }]}>{local("大厅", "Lobby")}</Text>
      <Action token={token} testID="undercover-start-match" label={local("开始游戏", "Start match")} primary disabled={busy}
        onPress={() => void send({ type: "start_match" })} />
    </View>
    <Text style={{ color: token("stage-muted") }}>
      {`${state.rules.playerCount} ${local("人", "players")} · ${state.rules.undercoverCount} ${local("卧底", "undercover")}${state.rules.blankCount ? ` + ${state.rules.blankCount} ${local("白板", "blank")}` : ""}`}
    </Text>
    <View style={styles.seatGrid}>
      {state.seats.map(seat => <Action token={token} key={seat.seat} selected={edit === seat.seat}
        label={`${seat.seat} · ${seat.nickname}${seat.lanClaimed ? " ✓" : ""}`}
        onPress={() => { setEdit(seat.seat); setName(seat.nickname); }} />)}
    </View>
    {edit !== null ? <>
      <Field token={token} label={local("昵称", "Nickname")} value={name} onChangeText={setName} />
      <View style={styles.row}>
        <Action token={token} label={local("保存昵称", "Save nickname")} onPress={() => {
          void send({ type: "set_seat_nickname", seat: edit, nickname: name })
            .then(result => { if (result !== false) setEdit(null); });
        }} />
        <Action token={token} label={local("取消", "Cancel")} onPress={() => setEdit(null)} />
      </View>
    </> : null}
    {state.rules.surfaceMode === "lan_companion" ? <LanRoom {...{ state, token, language, send, busy, client }} /> : null}
    <UndercoverRules rules={state.rules} {...{ token, language, send }} busy={busy} />
  </>;
}

function LanRoom({ state, token, language, send, busy, client }: GameView & { client: BusinessClient }) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const url = state.lan.baseUrl;
  const qr = (() => {
    if (!url) return null;
    const matrix = encodeQrMatrix(url);
    const path = createSkiaPath();
    matrix.forEach((row, y) => row.forEach((dark, x) => { if (dark) path.commands.addRect(Skia.XYWHRect(4 + x, 4 + y, 1, 1)); }));
    return { path: path.snapshot(), size: matrix.length + 8 };
  })();
  function code(size: number) {
    return qr ? <Canvas style={{ width: size, height: size, backgroundColor: token("face-ivory-core") }}>
      <Path path={qr.path} color={token("stage-bg")} transform={[{ scale: size / qr.size }]} />
    </Canvas> : null;
  }
  return <>
    {url ? <>
      <Pressable testID="undercover-lan-qr" accessibilityRole="button" accessibilityLabel={local("放大扫码二维码", "Enlarge QR code")} onPress={() => setExpanded(true)}>{code(120)}</Pressable>
      <Text testID="undercover-lan-url" selectable style={{ color: token("stage-fg") }}>{url}</Text>
      <View style={styles.row}>
        <Action token={token} label={local("复制地址", "Copy address")} onPress={() => void client.copyText(url).catch(error => setError(describeHostError(error)))} />
      </View>
      {state.lan.claimedSeats.map(seat => <Action token={token} key={seat} label={`${local("释放座位", "Release seat")} ${seat}`}
        disabled={busy} onPress={() => void send({ type: "release_lan_seat", seat })} />)}
    </> : null}
    {error || state.lan.error ? <Text selectable style={{ color: token("stage-fg") }}>{error || state.lan.error}</Text> : null}
    {expanded && qr ? <Modal visible supportedOrientations={LANDSCAPE_BOTH} onRequestClose={() => setExpanded(false)}>
      <View style={[styles.qrModal, { backgroundColor: token("stage-bg") }]}>{code(230)}
        <Action token={token} label={local("关闭", "Close")} onPress={() => setExpanded(false)} />
      </View>
    </Modal> : null}
  </>;
}

const styles = StyleSheet.create({
  capsule: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", gap: 2, borderWidth: 1, borderRadius: RADIUS.surface, paddingHorizontal: 10, paddingVertical: 6 },
  capsuleError: { maxWidth: 180 },
  overlay: { flex: 1, justifyContent: "center", alignItems: "center", padding: 18 },
  controls: { borderRadius: RADIUS.surface, borderWidth: 1, width: 540, maxWidth: "100%", maxHeight: "100%" },
  controlContent: { gap: 12, padding: 16 },
  canvas: { flex: 1, borderWidth: 1, borderRadius: RADIUS.surface }, content: { gap: 9, padding: 12 },
  fill: { flex: 1, minWidth: 0 }, title: { ...TEXT.sectionTitle },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  seatGrid: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  qrModal: { flex: 1, justifyContent: "center", alignItems: "center", gap: 12 },
});
