import { VoiceRuntime, type VoiceAudioPort, type VoiceSocket } from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

class SocketFixture implements VoiceSocket {
  writes: Array<Record<string, unknown>> = [];
  private values: Array<string | null> = [];
  private reader?: (value: string | null) => void;
  read(): Promise<string | null> {
    if (this.values.length) return Promise.resolve(this.values.shift()!);
    return new Promise((resolve) => { this.reader = resolve; });
  }
  async write(value: string) { this.writes.push(JSON.parse(value)); }
  async close() { this.push(null); }
  push(value: unknown) {
    const raw = value === null ? null : JSON.stringify(value);
    if (this.reader) { const reader = this.reader; this.reader = undefined; reader(raw); }
    else this.values.push(raw);
  }
}

export async function verifyWakeRuntime() {
  const originalTimeout = globalThis.setTimeout;
  const originalNow = Date.now;
  const clockStart = originalNow();
  Date.now = () => clockStart + Math.floor((originalNow() - clockStart) * (12000 / 180));
  globalThis.setTimeout = ((handler: Parameters<typeof setTimeout>[0], delay?: number, ...args: unknown[]) =>
    originalTimeout(handler, delay && delay >= 6000 && delay <= 12000 ? Math.round(delay * 180 / 12000) : delay, ...args)) as typeof setTimeout;
  try {
    let state = "idle", mode = "idle", permission = "granted", ready = true;
    let wakeFocus = "", audioError = "";
    let wakeStartFailure: Error | undefined;
    let wakeAttempts = 0;
    let wakeWord = "", muted = false, playback = 0, starts = 0, stops = 0, cues = 0;
    let autoStandby = true;
    const audio: VoiceAudioPort = {
      beginWake: () => 0, startWake: async () => {
        wakeAttempts++;
        if (wakeStartFailure) throw wakeStartFailure;
        audio.setCaptureMode("kws");
        return true;
      },
      requestPermission: () => permission,
      start: () => { state = "running"; wakeFocus = ""; audioError = ""; starts++; },
      setCaptureMode: (next) => {
        if (state !== "running") audio.start(true);
        mode = next; muted = false; wakeWord = "";
      },
      playReadyCue: () => { cues++; },
      stop: () => { state = "idle"; mode = "idle"; wakeFocus = ""; audioError = ""; stops++; },
      enqueue: (pcm) => { playback += pcm.length; },
      clearPlayback: () => { playback = 0; },
      setMuted: (next) => { muted = next; },
      drainCapture: () => [],
      status: () => {
        const detected = wakeWord; wakeWord = "";
        return { state, permission, error: audioError, errorCode: audioError, wakeFocus, queuedPlaybackMs: playback ? 10 : 0, captureMode: mode, wakeWord: detected, kwsReady: ready };
      },
    };
    const saved = new Map([["voice", JSON.stringify({ apiKey: "test-key" })]]);
    const sockets: SocketFixture[] = [];
    const voice = new VoiceRuntime({
      vault: { get: (key) => saved.get(key) ?? "", set: (key, value) => { saved.set(key, value); }, remove: (key) => { saved.delete(key); } },
      audio,
      connect: async () => { const socket = new SocketFixture(); sockets.push(socket); return socket; },
      canAutoStandby: () => autoStandby,
      onState: () => {}, requestTask: async () => "done", cancelTask: () => {},
    });
    check(voice.snapshot().phase === "idle" && voice.snapshot().microphonePermission === "granted",
      "runtime did not expose an idle granted-permission snapshot");
    // 有语音 Key 且麦克风权限正常时，无需手动开启 LIVE 即自动进入本地唤醒待机。
    voice.refreshCredentials();
    await wait(25);
    check(voice.snapshot().phase === "standby" && starts === 1, "configured voice did not automatically enter local standby");
    wakeWord = "Hey_LULU";
    await wait(85);
    const first = sockets[0];
    check(voice.snapshot().phase === "connecting" && first.writes[0]?.type === "session.create", "wake did not initiate Realtime");
    first.push({ type: "session.created" });
    await wait(35);
    check(voice.snapshot().phase === "listening" && starts === 1 && cues === 1, "ready cue restarted microphone or missed listening");
    first.push({ type: "conversation.item.input_audio_transcription.started" });
    await wait(25);
    check(!first.writes.some((item) => item.type === "response.cancel"), "user speech cancelled an idle response");
    await wait(210);
    check(voice.snapshot().phase === "listening", "long user speech was treated as idle");
    first.push({ type: "conversation.item.input_audio_transcription.completed" });
    await wait(35);
    check(voice.snapshot().phase === "listening", "speech completion ended session before reply");
    first.push({ type: "response.output_audio.started", response_id: "r1" });
    first.push({ type: "response.output_audio.delta", response_id: "r1", delta: "AAAAAA==" });
    first.push({ type: "response.output_audio.done", response_id: "r1" });
    await wait(40);
    check(voice.snapshot().phase === "speaking" && playback > 0, "server done skipped playback drain");
    playback = 0;
    await wait(40);
    check(voice.snapshot().phase === "listening", "drained playback did not reopen listening");
    voice.mute(true);
    await wait(210);
    check(voice.snapshot().phase === "standby" && !voice.snapshot().muted && !muted && starts === 1 && stops === 0,
      "auto sleep did not return to unmuted local wake on same stream");
    check(first.writes.some((item) => item.type === "session.close"), "auto sleep did not close session");

    wakeWord = "嘿露露";
    await wait(85);
    const second = sockets[1];
    second.push({ type: "session.created" });
    await wait(35);
    check(!JSON.stringify(second.writes[0]).includes("end_conversation"),
      "model still received a conversation-ending tool");
    second.push({ type: "response.output_audio.started", response_id: "r2" });
    second.push({ type: "response.output_audio.delta", response_id: "r2", delta: "AAAAAA==" });
    second.push({ type: "response.output_audio.done", response_id: "r2", status_code: "20000002" });
    await wait(40);
    playback = 0;
    await wait(40);
    check(voice.snapshot().phase === "listening", "provider exit hint ended conversation after playback");
    await wait(210);
    check(voice.snapshot().phase === "standby", "second conversation did not end after 12 seconds of silence");

    wakeWord = "Hey_LULU";
    await wait(85);
    const third = sockets[2];
    third.push({ type: "session.created" });
    await wait(35);
    third.push({ type: "conversation.item.input_audio_transcription.started" });
    third.push({ type: "input_audio_buffer.committed" });
    await wait(50);
    third.push({ type: "conversation.item.input_audio_transcription.completed" });
    await wait(155);
    check(voice.snapshot().phase === "standby", "late transcription completion restarted the silence window");

    const initialStarts = Number(starts);
    const initialSockets = sockets.length;
    wakeWord = "Hey_LULU";
    await wait(85);
    sockets.at(-1)!.push({ type: "session.created" });
    await wait(35);
    state = "error";
    audioError = "AUDIOFOCUS_LOSS_TRANSIENT";
    wakeFocus = "waiting";
    await wait(300);
    check(voice.snapshot().phase === "error" && voice.snapshot().error.includes(audioError),
      "temporary focus loss did not surface through the failed session");
    check(starts === initialStarts && sockets.length === initialSockets + 1,
      "temporary focus loss restarted capture or opened a cloud connection before gain");

    wakeFocus = "ready";
    await wait(300);
    check(voice.snapshot().phase === "standby" && !voice.snapshot().error && starts === initialStarts + 1,
      "audio focus gain did not rebuild local wake and clear the visible error");
    check(sockets.length === initialSockets + 1, "recovery opened a cloud connection");
    wakeWord = "Hey_LULU";
    await wait(85);
    check(sockets.length === initialSockets + 2, "the next wake word did not start a new session");
    const recovered = sockets.at(-1)!;
    recovered.push({ type: "session.created" });
    await wait(35);
    recovered.push(null);
    await wait(45);
    check(voice.snapshot().phase === "error" && voice.snapshot().error.includes("websocket.read"),
      "a network failure was hidden by automatic standby instead of surfacing its error");
    await voice.enterStandby();
    check(voice.snapshot().phase === "standby" && !voice.snapshot().error,
      "explicit retry after a network failure did not rebuild local standby");

    const focusLossStarts = Number(starts);
    state = "error";
    audioError = "AUDIOFOCUS_LOSS_TRANSIENT";
    wakeFocus = "waiting";
    await wait(85);
    autoStandby = false;
    wakeFocus = "ready";
    await wait(280);
    check(state === "error" && starts === focusLossStarts,
      "late focus gain reopened the microphone while auto standby was disallowed");
    autoStandby = true;
    wakeFocus = "";
    audioError = "";
    state = "idle";
    voice.stop();
    await voice.enterStandby();
    state = "error";
    audioError = "AUDIOFOCUS_LOSS_TRANSIENT";
    wakeFocus = "waiting";
    await wait(85);
    const attemptsBeforeModelFailure = wakeAttempts;
    wakeStartFailure = Object.assign(new Error("Wake model could not be loaded"), { code: "MODEL_LOAD" });
    wakeFocus = "ready";
    await wait(570);
    check(wakeAttempts === attemptsBeforeModelFailure + 1, "failed model load repeatedly retried after focus gain");
    check(voice.snapshot().phase === "error" && voice.snapshot().error.includes("MODEL_LOAD"),
      "the resume attempt lost the wake model's original failure");
    wakeStartFailure = undefined;

    await voice.enterStandby();
    state = "error";
    audioError = "AUDIOFOCUS_LOSS_TRANSIENT";
    wakeFocus = "waiting";
    await wait(85);
    const beforePermanentLoss = wakeAttempts;
    audioError = "AUDIOFOCUS_LOSS";
    wakeFocus = "";
    await wait(300);
    check(wakeAttempts === beforePermanentLoss && voice.snapshot().phase === "error" &&
      voice.snapshot().error.includes('"stage":"wake.focus"'),
      "permanent focus loss silently requested a new focus or lost its terminal error");
    await voice.enterStandby();
    check(voice.snapshot().phase === "standby", "explicit retry after permanent loss did not restart listening");


    voice.stop();
    ready = false;
    await voice.enterStandby();
    check(voice.snapshot().phase === "error" && voice.snapshot().error.includes("wake.start") &&
      voice.snapshot().error.includes("wake model ready: false") && state === "idle" && stops > 0,
      "unavailable KWS was shown as listening or lost its failure details");
    voice.close();

    let completeAppend!: () => void;
    let appendEntered = false, closeWritten = false;
    const socket = new SocketFixture();
    const ordering = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio,
      connect: async () => ({
        read: () => socket.read(),
        write: async (raw) => {
          const message = JSON.parse(String(raw));
          if (message.type === "input_audio_buffer.append") {
            appendEntered = true;
            await new Promise<void>((resolve) => { completeAppend = resolve; });
          }
          if (message.type === "session.close") closeWritten = true;
        },
        close: () => socket.close(),
      }),
      canAutoStandby: () => false,
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await ordering.start();
    socket.push({ type: "session.created" });
    await wait(35);
    check(appendEntered, "capture write did not begin");
    ordering.endSession();
    check(!closeWritten, "session.close overtook an active PCM write");
    completeAppend();
    await wait(25);
    check(closeWritten, "session.close was not sent after PCM write");
    ordering.close();

    ready = true;
    permission = "undetermined";
    let permissionRequests = 0;
    const permissionAudio = {
      ...audio,
      requestPermission: () => {
        permissionRequests++;
        return permission;
      },
    };
    const permissionVoice = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio: permissionAudio,
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    check(permissionVoice.snapshot().microphonePermission === "undetermined",
      "initial snapshot did not expose the native microphone permission");
    await permissionVoice.enterStandby();
    check(permissionVoice.snapshot().phase === "permission" &&
      permissionVoice.snapshot().microphonePermission === "undetermined" &&
      permissionRequests === 1,
      "first microphone request did not wait for the platform callback");
    permission = "denied";
    await wait(280);
    check(permissionVoice.snapshot().phase === "error" &&
      permissionVoice.snapshot().microphonePermission === "denied" &&
      permissionVoice.snapshot().error.includes("@lulu:runtimeMicrophonePermissionDenied") &&
      permissionRequests === 1,
      "denied microphone permission did not surface an explicit permission error");
    permission = "granted";
    check(permissionVoice.refreshMicrophonePermission() === "granted",
      "permission refresh did not observe the system settings change");
    await permissionVoice.enterStandby();
    check(permissionVoice.snapshot().phase === "standby" &&
      permissionVoice.snapshot().microphonePermission === "granted" &&
      !permissionVoice.snapshot().error,
      "granting microphone permission did not recover local standby");
    permissionVoice.close();

    permission = "undetermined";
    const requestsBeforeCancelled = permissionRequests;
    const cancelledVoice = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio: { ...audio, requestPermission: () => { permissionRequests++; return permission; } },
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await cancelledVoice.enterStandby();
    check(cancelledVoice.snapshot().phase === "permission" &&
      permissionRequests === requestsBeforeCancelled + 1,
      "cancelled microphone request did not wait for the platform callback");
    permission = "cancelled";
    check(cancelledVoice.refreshMicrophonePermission() === "cancelled" &&
      cancelledVoice.snapshot().microphonePermission === "cancelled",
      "permission refresh did not expose a cancelled request");
    await wait(280);
    check(cancelledVoice.snapshot().phase === "error" &&
      cancelledVoice.snapshot().microphonePermission === "cancelled" &&
      permissionRequests === requestsBeforeCancelled + 1,
      "cancelled microphone request stayed in permission polling or retried");
    await cancelledVoice.enterStandby();
    check(permissionRequests === requestsBeforeCancelled + 1,
      "automatic standby re-prompted a cancelled microphone permission");
    await cancelledVoice.retryWake();
    check(permissionRequests === requestsBeforeCancelled + 2,
      "explicit retry did not re-request a cancelled microphone permission");
    cancelledVoice.close();

    permission = "undetermined";
    const requestsBeforePermissionStageRetry = permissionRequests;
    const permissionStageVoice = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio: { ...audio, requestPermission: () => { permissionRequests++; return permission; } },
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await permissionStageVoice.enterStandby();
    check(permissionStageVoice.snapshot().phase === "permission" &&
      permissionRequests === requestsBeforePermissionStageRetry + 1,
      "permission wait did not start from an undetermined request");
    permission = "cancelled";
    check(permissionStageVoice.refreshMicrophonePermission() === "cancelled" &&
      permissionStageVoice.snapshot().phase === "permission",
      "permission refresh did not expose cancelled during the wait");
    await permissionStageVoice.retryWake();
    check(permissionStageVoice.snapshot().phase === "error" &&
      permissionStageVoice.snapshot().microphonePermission === "cancelled" &&
      permissionRequests === requestsBeforePermissionStageRetry + 2,
      "explicit retry during permission wait did not re-request a cancelled microphone permission");
    permissionStageVoice.close();

    permission = "undetermined";
    const requestsBeforePollingRecovery = permissionRequests;
    const pollingVoice = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio: { ...audio, requestPermission: () => { permissionRequests++; return permission; } },
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await pollingVoice.enterStandby();
    check(pollingVoice.snapshot().phase === "permission" &&
      permissionRequests === requestsBeforePollingRecovery + 1,
      "permission polling did not wait for the first system request");
    permission = "granted";
    await wait(280);
    check(pollingVoice.snapshot().phase === "standby" &&
      pollingVoice.snapshot().microphonePermission === "granted" &&
      !pollingVoice.snapshot().error &&
      permissionRequests === requestsBeforePollingRecovery + 1,
      "microphone permission grant did not automatically resume local standby");
    pollingVoice.close();

    permission = "granted";
    ready = true;
    const preparations: Array<(started: boolean) => void> = [];
    const preparingVoice = new VoiceRuntime({
      vault: { get: () => JSON.stringify({ apiKey: "test-key" }), set: () => {}, remove: () => {} },
      audio: {
        ...audio,
        beginWake: () => 0, startWake: () => new Promise<boolean>((resolve) => preparations.push(resolve)),
      },
      connect: async () => new SocketFixture(),
      onState: () => {},
    });
    const abandoned = preparingVoice.enterStandby();
    await preparingVoice.enterStandby();
    check(preparations.length === 1, "pending wake preparation was duplicated");
    preparingVoice.stopStandby();
    const current = preparingVoice.enterStandby();
    preparations[0](true);
    await abandoned;
    check(preparingVoice.snapshot().phase === "idle", "leaving a route allowed stale preparation to publish standby");
    audio.setCaptureMode("kws");
    preparations[1](true);
    await current;
    check(preparingVoice.snapshot().phase === "standby", "new wake preparation was cancelled by the old completion");
    preparingVoice.stopStandby();
    const closing = preparingVoice.enterStandby();
    preparingVoice.close();
    preparations[2](true);
    await closing;
    check(preparingVoice.snapshot().phase === "idle", "closed runtime resumed wake after model loading");

    permission = "undetermined";
    const requestsBeforeNoKey = permissionRequests;
    const noKeyVoice = new VoiceRuntime({
      vault: { get: () => "{}", set: () => {}, remove: () => {} },
      audio: { ...audio, requestPermission: () => { permissionRequests++; return permission; } },
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await noKeyVoice.retryWake();
    check(noKeyVoice.snapshot().phase === "idle" &&
      noKeyVoice.snapshot().microphonePermission === "undetermined" &&
      permissionRequests === requestsBeforeNoKey + 1,
      "explicit permission retry without a voice key did not request microphone access");
    permission = "granted";
    await wait(280);
    check(noKeyVoice.snapshot().phase === "idle" &&
      noKeyVoice.snapshot().microphonePermission === "granted" &&
      permissionRequests === requestsBeforeNoKey + 1,
      "permission polling without a voice key did not update without opening standby");
    noKeyVoice.close();

    permission = "undetermined";
    const requestsBeforeCancelledNoKey = permissionRequests;
    let cancelledNoKeyStatusCalls = 0;
    const cancelledNoKeyVoice = new VoiceRuntime({
      vault: { get: () => "{}", set: () => {}, remove: () => {} },
      audio: {
        ...audio,
        requestPermission: () => { permissionRequests++; return permission; },
        status: () => { cancelledNoKeyStatusCalls++; return audio.status(); },
      },
      connect: async () => new SocketFixture(),
      onState: () => {}, requestTask: async () => "", cancelTask: () => {},
    });
    await cancelledNoKeyVoice.retryWake();
    check(cancelledNoKeyVoice.snapshot().phase === "idle" &&
      cancelledNoKeyVoice.snapshot().microphonePermission === "undetermined" &&
      permissionRequests === requestsBeforeCancelledNoKey + 1,
      "permission retry without a voice key did not wait for the platform callback");
    permission = "cancelled";
    await wait(280);
    const statusCallsAfterCancel = cancelledNoKeyStatusCalls;
    check(cancelledNoKeyVoice.snapshot().phase === "idle" &&
      cancelledNoKeyVoice.snapshot().microphonePermission === "cancelled" &&
      permissionRequests === requestsBeforeCancelledNoKey + 1,
      "cancelled microphone permission without a voice key did not stop polling");
    await wait(600);
    check(cancelledNoKeyStatusCalls === statusCallsAfterCancel,
      "cancelled microphone permission without a voice key kept polling native status");
    cancelledNoKeyVoice.close();
  } finally {
    Date.now = originalNow;
    globalThis.setTimeout = originalTimeout;
  }
}
