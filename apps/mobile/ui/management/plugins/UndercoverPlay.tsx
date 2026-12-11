import { TEXT } from "../../font";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  UNDERCOVER_ROLE_LABELS,
  UNDERCOVER_WINNER_LABELS,
  type UndercoverCommand,
  type UndercoverPublicState,
} from "../../../shared/plugin-public/undercover";
import { Action } from "../controls";
import type { UndercoverUi } from "./UndercoverSettings";
import { RADIUS } from "../../radius";

export type StageCommand = Exclude<
  UndercoverCommand,
  { type: "set_deal_reveal" } | { type: "confirm_deal" } | { type: "finish_dealing" }
>
  | { readonly type: "set_deal_reveal"; readonly seat: number; readonly unlocked: boolean }
  | { readonly type: "confirm_deal"; readonly seat: number }
  | { readonly type: "finish_dealing" };

export type GameView = UndercoverUi & {
  state: UndercoverPublicState;
  send: (command: StageCommand) => Promise<unknown>;
};

function Privacy({ token, title, testID, threshold, change, children }: {
  token: UndercoverUi["token"]; title: string; testID: string; threshold: number;
  change: (open: boolean) => Promise<unknown>; children: (close: () => void) => ReactNode;
}) {
  const [wanted, setWanted] = useState(false);
  // 传给 children 的 close 只能依赖 state；命令串行与卸载补发都放在 effect 里执行，
  // 这样 render 期不读写 ref，编译器可以缓存这个组件。
  const held = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef(Promise.resolve<unknown>(undefined));
  const latestSend = useRef(change);
  const firstRun = useRef(true);
  const opened = useRef(false);
  useEffect(() => { latestSend.current = change; }, [change]);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    opened.current = wanted;
    queue.current = queue.current.then(() => latestSend.current(wanted));
  }, [wanted]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (opened.current) {
      const last = latestSend.current;
      void queue.current.then(() => last(false));
    }
  }, []);
  const close = () => setWanted(false);

  return <>
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected: wanted }}
      onPressIn={() => {
        held.current = false;
        timer.current = setTimeout(() => {
          held.current = true;
          setWanted(true);
        }, threshold);
      }} onPressOut={() => {
        clearTimeout(timer.current);
        if (held.current) setWanted(false);
      }} onPress={() => { if (!held.current) setWanted(open => !open); }}
      style={[styles.privateButton, { borderColor: token("stage-pill-border"), backgroundColor: token("stage-tile") }]}>
      <Text style={{ color: token("stage-fg"), fontWeight: "500" }}>{title}</Text>
    </Pressable>
    {wanted ? children(close) : null}
  </>;
}

export function Dealing({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const n = state.dealingSeat;
  const seat = state.seats.find(item => item.seat === n);
  const lan = state.rules.surfaceMode === "lan_companion";
  if (!seat || n === null) {
    const ready = state.seats.filter(item => item.dealtConfirmed).length;
    const waiting = lan && ready < state.seats.length;
    return <>
      <Text accessibilityRole="header" style={[styles.heading, { color: token("stage-fg") }]}>
        {waiting ? local("等待玩家确认", "Waiting for players") : local("发词完成", "Words dealt")}
      </Text>
      <Text style={{ color: token("stage-muted") }}>{`${local("已确认", "Confirmed")} ${ready} / ${state.seats.length}`}</Text>
      {waiting ? <View style={styles.row}>
        <Action token={token} testID="undercover-finish-dealing" label={local("结束发词", "Finish dealing")} disabled={busy}
          onPress={() => void send({ type: "finish_dealing" })} />
      </View> : null}
    </>;
  }
  const reveal = state.dealingReveal?.seat === n ? state.dealingReveal : null;
  const confirmed = state.seats.filter(item => item.dealtConfirmed).length;
  const waiting = state.seats.filter(item => !item.dealtConfirmed).map(item => item.seat);
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("stage-fg") }]}>{`${n} · ${seat.nickname}`}</Text>
    <Text style={{ color: token("stage-muted") }}>
      {`${local("已领", "Confirmed")} ${confirmed} / ${state.seats.length}${waiting.length ? ` · ${local("等待", "Waiting")} ${waiting.join(" · ")}` : ""}`}
    </Text>
    {/* 扫码模式的 dealingSeat 恒为 null，不会进入本机单座位视图。 */}
    <Privacy key={n} token={token} title={local("按住查看这个词", "Hold to reveal the word")} testID="undercover-privacy-shield" threshold={220}
      change={unlocked => send({ type: "set_deal_reveal", seat: n, unlocked })}>
      {close => reveal ? <View testID="undercover-dealt-word" style={styles.stack}>
        <Text style={[styles.heading, { color: token("eye-core") }]}>{reveal.word === null ? local("白板", "Blank") : reveal.word}</Text>
        <Text style={{ color: token("stage-fg") }}>
          {reveal.word === null
            ? local("你没有词，请伪装成平民混过去。", "You have no word. Blend in with the civilians.")
            : local("记住它，松手后立即隐藏。", "Remember it; it hides as soon as you release.")}
        </Text>
        <View style={styles.row}>
          <Action token={token} testID="undercover-hide-word" label={local("隐藏词面", "Hide word")} onPress={close} />
        </View>
      </View> : null}
    </Privacy>
    <View style={styles.row}>
      <Action token={token} testID="undercover-deal-confirm" label={local("确认领词", "Confirm word")} disabled={busy} primary
        onPress={() => void send({ type: "confirm_deal", seat: n })} />
    </View>
  </>;
}

export function RoundIntro({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const startSeat = state.speakingOrder[0];
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("stage-fg") }]}>
      {`${local("第", "Round")} ${state.round} ${local("轮", "")}`}
    </Text>
    <Text style={{ color: token("stage-fg") }}>{startSeat === undefined ? local("没有存活玩家", "No living players") : `${local("从", "Starts at")} ${startSeat} ${local("号开始", "")}`}</Text>
    <Text style={{ color: token("stage-muted") }}>{state.speakingOrder.join(" → ")}</Text>
    <View style={styles.row}>
      <Action token={token} testID="undercover-start-speaking" label={local("开始发言", "Start speaking")} primary
        disabled={busy || state.speakingOrder.length === 0} onPress={() => void send({ type: "start_speaking" })} />
      <Action token={token} label={local("直接投票", "Start voting")} disabled={busy} onPress={() => void send({ type: "start_voting" })} />
    </View>
  </>;
}

export function Speaking({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const speaker = state.seats.find(seat => seat.seat === state.currentSpeakerSeat);
  const orderIndex = state.currentSpeakerSeat === null ? -1 : state.speakingOrder.indexOf(state.currentSpeakerSeat);
  const nextSeat = orderIndex >= 0 && orderIndex + 1 < state.speakingOrder.length ? state.speakingOrder[orderIndex + 1]! : null;
  const nextName = nextSeat === null ? "" : ` · ${state.seats.find(seat => seat.seat === nextSeat)?.nickname ?? ""}`;
  const seconds = Math.ceil(state.speechRemainingMs / 1000);
  return <>
    <Text style={[styles.heading, { color: token("stage-fg") }]}>
      {`${speaker ? `${speaker.seat} · ${speaker.nickname}` : local("发言", "Speech")} · ${seconds}s`}
    </Text>
    <Text style={{ color: token("stage-muted") }}>{state.speakingOrder.join(" → ")}</Text>
    {nextSeat !== null ? <Text style={{ color: token("stage-muted") }}>{`${local("下一位", "Next up")} ${nextSeat}${nextName}`}</Text> : null}
    <View style={styles.row}>
      <Action token={token} label={local("暂停主持", "Pause hosting")} disabled={busy} onPress={() => void send({ type: "set_paused", paused: true })} />
      <Action token={token} primary testID="undercover-next-speaker" label={local("结束本次发言", "End this speech")} disabled={busy}
        onPress={() => void send({ type: "next_speaker" })} />
      <Action token={token} testID="undercover-start-voting" label={local("进入投票", "Start voting")} disabled={busy}
        onPress={() => void send({ type: "start_voting" })} />
    </View>
  </>;
}

export function Voting({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const alive = state.seats.filter(seat => seat.alive);
  const lan = state.rules.surfaceMode === "lan_companion";
  return <>
    <Text style={[styles.heading, { color: token("stage-fg") }]}>
      {lan ? `${local("已收票", "Ballots")} ${state.votesCast} / ${alive.length}` : `${local("已记录", "Recorded")} ${state.votesCast} ${local("票", "votes")}`}
    </Text>
    {lan ? <>
      <Text style={{ color: token("stage-muted") }}>{local("玩家在自己的手机上投票，可弃票或改票。", "Players vote on their own phones; abstain and re-vote are allowed.")}</Text>
      {state.votesCast < alive.length ? <Text style={{ color: token("stage-muted") }}>{`${local("还有", "Still waiting for")} ${alive.length - state.votesCast} ${local("人未提交；封票后未提交按弃票", "ballot(s); missing votes abstain")}`}</Text> : null}
    </> : <>
      <Text style={{ color: token("stage-muted") }}>{local("主持人点按 +/- 记录本机投票。", "Host records on-device ballots with +/-.")}</Text>
      {alive.map(seat => {
        const votes = state.hostVoteTally[seat.seat] ?? 0;
        return <View key={seat.seat} style={styles.voteRow}>
          <Text style={[styles.fill, { color: token("stage-fg") }]}>{`${seat.seat} · ${seat.nickname}`}</Text>
          <Action token={token} label="−" disabled={busy || votes <= 0} onPress={() => void send({ type: "remove_host_vote", targetSeat: seat.seat })} />
          <Text style={{ width: 26, textAlign: "center", color: token("stage-fg") }}>{votes}</Text>
          <Action token={token} label="+" disabled={busy} onPress={() => void send({ type: "add_host_vote", targetSeat: seat.seat })} />
        </View>;
      })}
    </>}
    <View style={styles.row}>
      <Action token={token} primary testID="undercover-close-voting" label={local("封票并结算", "Close and tally")} disabled={busy}
        onPress={() => void send({ type: "close_voting" })} />
    </View>
  </>;
}

export function VoteReveal({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const tally = state.voteTally ?? [];
  const eliminated = state.lastEliminated;
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("stage-fg") }]}>
      {eliminated
        ? `${eliminated.seat} ${local("号出局", "is out")} · ${UNDERCOVER_ROLE_LABELS[eliminated.role][language]}`
        : local("本轮平票，无人出局", "Tie this round; nobody is out")}
    </Text>
    {tally.map(item => <Text key={item.seat} style={{ color: token("stage-muted") }}>{`${item.seat} ${local("号", "")} · ${item.votes} ${local("票", "votes")}`}</Text>)}
    <View style={styles.row}>
      <Action token={token} primary testID="undercover-next-round" label={local("进入下一轮", "Next round")} disabled={busy}
        onPress={() => void send({ type: "next_round" })} />
    </View>
  </>;
}

export function GameOver({ state, token, language, send, busy }: GameView) {
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const winner = state.winner ? UNDERCOVER_WINNER_LABELS[state.winner][language] : local("对局结束", "Game over");
  const reason = state.winReason === "all_undercover_camp_eliminated"
    ? local("卧底阵营全部出局，平民获胜。", "All undercover-camp players were eliminated.")
    : state.winReason === "undercover_parity"
      ? local("卧底阵营存活人数追平平民。", "The undercover camp reached parity with civilians.")
      : "";
  return <>
    <Text accessibilityRole="header" style={[styles.heading, { color: token("stage-fg") }]}>{winner}</Text>
    {reason ? <Text style={{ color: token("stage-muted") }}>{reason}</Text> : null}
    {(state.revealedSeats ?? []).map(seat => <Text key={seat.seat} style={{ color: token("stage-fg") }}>
      {`${seat.seat} · ${state.seats.find(item => item.seat === seat.seat)?.nickname ?? ""} · ${UNDERCOVER_ROLE_LABELS[seat.role][language]} · ${seat.word ?? local("白板", "Blank")}`}
    </Text>)}
    <View style={styles.row}>
      <Action token={token} primary testID="undercover-play-again" label={local("再来一局", "Play again")} disabled={busy}
        onPress={() => void send({ type: "play_again" })} />
      <Action token={token} label={local("返回大厅", "Back to lobby")} disabled={busy} onPress={() => void send({ type: "abort_match_to_lobby" })} />
    </View>
  </>;
}

const styles = StyleSheet.create({
  heading: { ...TEXT.sectionTitle },
  stack: { gap: 9 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  voteRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  fill: { flex: 1, minWidth: 0 },
  privateButton: { minHeight: 62, borderWidth: 1, borderRadius: RADIUS.surface, padding: 10, alignItems: "center", justifyContent: "center" },
});
