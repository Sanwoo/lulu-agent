import { Buffer } from "node:buffer";
import { VoiceRuntime } from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";
import { MockVoiceSocket, check, createMockAudio } from "../helpers/voice-async.js";

export async function verifyDoubaoProtocolEdges() {
  // 5. Concurrency & protocol edge cases on Doubao:
  //    - serverResponseDone local-drain barge-in (no 4s cancel timeout, no swallowed frames)
  //    - audio_started -> response.done without audio_done (no speaking deadlock)
  //    - multi-frame proactive send aborted & re-queued on barge-in
  //    - sequential FIFO notices (second waits for first playback to drain)
  //    - multi-turn text_delta resets transcript cleanly after proactive notice
  //    - awaitingTimer flushes noticeQueue instead of hanging up when VAD filtered noise
  //    - proactive send failure retains its stage and cause without poisoning reconnect
  const originalSetTimeout = globalThis.setTimeout;
  const originalDateNow = Date.now;
  let accelerateIdleTimers = false;
  let clockBase = originalDateNow();
  Date.now = () =>
    accelerateIdleTimers
      ? clockBase + Math.floor((originalDateNow() - clockBase) * (12000 / 120))
      : originalDateNow();
  globalThis.setTimeout = ((handler: Parameters<typeof setTimeout>[0], delay?: number, ...args: unknown[]) =>
    originalSetTimeout(
      handler,
      accelerateIdleTimers && delay && delay >= 6000 && delay <= 12000
        ? Math.round((delay * 120) / 12000)
        : delay,
      ...args,
    )) as typeof setTimeout;

  try {
    const edgeAudio = createMockAudio();
    const edgeSockets: MockVoiceSocket[] = [];
    let failNextSpeechCommit = false;
    const edgeVoice = new VoiceRuntime({
      vault: {
        get: () => JSON.stringify({ apiKey: "edge-doubao-key" }),
        set: () => {},
        remove: () => {},
      },
      audio: edgeAudio.port,
      canAutoStandby: () => false,
      connect: async () => {
        const inner = new MockVoiceSocket();
        edgeSockets.push(inner);
        return {
          read: () => inner.read(),
          write: async (raw: string) => {
            const parsed = JSON.parse(raw);
            if (parsed.type === "speech_text_buffer.commit" && failNextSpeechCommit) {
              failNextSpeechCommit = false;
              throw new Error("simulated socket write failure");
            }
            await inner.write(raw);
          },
          close: () => inner.close(),
        };
      },
      onState: () => {},
    });

    await edgeVoice.start();
    const es = edgeSockets[0];
    es.push({ type: "session.created" });
    await wait(25);

    // 5a. Doubao serverResponseDone local-drain barge-in: server sends response.done early, local audio still playing -> interrupt clears locally without response.cancel!
    es.push({ type: "response.output_audio.started", response_id: "r_early" });
    es.push({
      type: "response.output_audio.delta",
      response_id: "r_early",
      delta: Buffer.alloc(960).toString("base64"),
    });
    es.push({ type: "response.output_audio.done", response_id: "r_early" });
    es.push({ type: "response.done", response: { id: "r_early" } });
    edgeAudio.setQueuedPlaybackMs(1500);
    await wait(30);
    check(edgeVoice.snapshot().phase === "speaking", "expected local playback still speaking");
    edgeVoice.interrupt();
    await wait(20);
    check(
      edgeVoice.snapshot().phase === "listening" &&
        !es.writes.some((w) => w.type === "response.cancel"),
      "post-response.done local-drain barge-in sent stale response.cancel",
    );

    // 5b. audio_started followed directly by response.done (missing audio_done) must NOT deadlock in speaking!
    es.push({ type: "response.output_audio.started", response_id: "r_truncated" });
    await wait(20);
    check(edgeVoice.snapshot().phase === "speaking", "audio_started did not enter speaking");
    es.push({ type: "response.done", response: { id: "r_truncated" } });
    edgeAudio.setQueuedPlaybackMs(0);
    await wait(45);
    check(
      edgeVoice.snapshot().phase === "listening",
      "missing audio_done before response.done deadlocked session in speaking",
    );

    // 5c. Multi-frame proactive notice aborted mid-send by user_speech_started is NOT spoken on top of user AND re-queues cleanly!
    let resumeBlockedUpdate: (() => void) | undefined;
    let blockOnce = true;
    const esOrigWrite = es.write.bind(es);
    es.write = async (raw: string) => {
      const parsed = JSON.parse(raw);
      await esOrigWrite(raw);
      if (parsed.type === "session.update" && blockOnce) {
        blockOnce = false;
        await new Promise<void>((r) => {
          resumeBlockedUpdate = r;
        });
      }
    };

    edgeVoice.enqueueNotice({
      id: "edge_abort_1",
      spokenText: "第一条可恢复通知",
      contextNote: "[Receipt abort_1]",
    });
    await wait(15);
    // User starts speaking while session.update is in flight!
    es.push({ type: "input_audio_buffer.speech_started" });
    await wait(15);
    resumeBlockedUpdate?.();
    await wait(25);
    check(
      !es.writes.some((w) => w.type === "speech_text_buffer.commit" && w.text === "第一条可恢复通知"),
      "aborted multi-frame notice still sent speech_text_buffer.commit during user speech",
    );

    // 5d. User stops speaking (`awaiting_reply`), VAD filters noise (no response.done), 12s awaitingTimer fires -> flushes re-queued notice instead of hanging up!
    clockBase = originalDateNow();
    accelerateIdleTimers = true;
    es.push({ type: "input_audio_buffer.speech_stopped" });
    await wait(160);
    accelerateIdleTimers = false;
    check(
      edgeVoice.snapshot().phase === "listening" &&
        es.writes.some((w) => w.type === "speech_text_buffer.commit" && w.text === "第一条可恢复通知"),
      "awaitingTimer dropped queued notice instead of flushing it",
    );

    // 5e. Sequential FIFO notices + clean multi-turn transcript reset:
    es.push({ type: "response.output_audio.started", response_id: "r_n1" });
    es.push({
      type: "response.output_audio.delta",
      response_id: "r_n1",
      delta: Buffer.alloc(960).toString("base64"),
    });
    await wait(25);
    edgeVoice.enqueueNotice({ id: "fifo_1", spokenText: "队列通知一" });
    edgeVoice.enqueueNotice({ id: "fifo_2", spokenText: "队列通知二" });
    es.push({ type: "response.output_audio.done", response_id: "r_n1" });
    es.push({ type: "response.done", response: { id: "r_n1" } });
    edgeAudio.setQueuedPlaybackMs(0);
    await wait(45);
    check(
      es.writes.some((w) => w.type === "speech_text_buffer.commit" && w.text === "队列通知一") &&
        !es.writes.some((w) => w.type === "speech_text_buffer.commit" && w.text === "队列通知二"),
      "FIFO notices dispatched concurrently before first notice finished speaking",
    );
    // Complete first notice's speech -> second notice dispatches!
    es.push({ type: "response.output_audio.started", response_id: "r_fifo_1" });
    es.push({ type: "response.output_audio.done", response_id: "r_fifo_1" });
    es.push({ type: "response.done", response: { id: "r_fifo_1" } });
    await wait(45);
    check(
      es.writes.some((w) => w.type === "speech_text_buffer.commit" && w.text === "队列通知二") &&
        edgeVoice.snapshot().transcript === "队列通知二",
      "second FIFO notice did not dispatch after first notice drained",
    );
    es.push({ type: "response.done", response: { id: "r_fifo_2" } });
    await wait(20);
    // Next turn's streaming text_delta must reset transcript rather than concatenating onto "队列通知二"!
    es.push({ type: "response.output_text.delta", response_id: "r_next_turn", delta: "全新回复" });
    await wait(20);
    check(
      edgeVoice.snapshot().transcript === "全新回复",
      `text_delta concatenated onto previous proactive transcript: ${edgeVoice.snapshot().transcript}`,
    );
    es.push({ type: "response.done", response: { id: "r_next_turn" } });
    await wait(20);

    // 5f. Proactive send failure retains its stage and cause without poisoning reconnect:
    failNextSpeechCommit = true;
    edgeVoice.enqueueNotice({ id: "fail_send_1", spokenText: "触发发送异常" });
    await wait(35);
    check(
      edgeVoice.snapshot().phase === "error" &&
        edgeVoice.snapshot().error.includes('"stage":"websocket.write"') &&
        edgeVoice.snapshot().error.includes("simulated socket write failure"),
      "proactive send failure lost its stage or underlying cause",
    );
    await edgeVoice.start();
    edgeSockets[1].push({ type: "session.created" });
    await wait(25);
    check(
      edgeVoice.snapshot().phase === "listening",
      "failed proactive send poisoned subsequent reconnected session",
    );
    edgeVoice.close();
  } finally {
    Date.now = originalDateNow;
    globalThis.setTimeout = originalSetTimeout;
  }
}
