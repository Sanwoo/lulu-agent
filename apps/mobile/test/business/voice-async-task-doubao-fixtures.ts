import { Buffer } from "node:buffer";
import {
  VoiceRuntime,
  VoiceTaskCoordinator,
  type VoiceTaskRunHooks,
} from "../../business/voice/index.js";
import { createDoubaoDuplexV3Protocol } from "@lulu/runtime/voice";
import { wait } from "../helpers/async.js";
import { createMemoryVault } from "../helpers/factories.js";
import {
  MockVoiceSocket,
  check,
  createMockAudio,
  readDoubaoToolOutput,
} from "../helpers/voice-async.js";

export async function verifyDoubaoAsyncTasks() {
  // 2. Doubao Duplex V3: immediate acknowledgement, WHEN_IDLE delivery, and connection survival.
  const vault = createMemoryVault({
    voice: JSON.stringify({ apiKey: "test-doubao-key", wakeEnabled: true }),
  });
  const audio = createMockAudio();
  const sockets: MockVoiceSocket[] = [];
  let cancelCalls = 0;
  const queuedMessages: Array<{ taskId: string; message: string; behavior: string }> = [];
  let activeRun:
    | {
        prompt: string;
        hooks: VoiceTaskRunHooks;
        resolve: (value: { answer: string; taskId?: string }) => void;
        reject: (error: Error) => void;
      }
    | undefined;

  let voice!: VoiceRuntime;
  const coordinator = new VoiceTaskCoordinator({
    defaultLanguage: () => "zh-CN",
    runTask: async (prompt, hooks) => {
      return new Promise((resolve, reject) => {
        activeRun = { prompt, hooks, resolve, reject };
      });
    },
    cancelRunningTask: async () => {
      cancelCalls++;
      return true;
    },
    sendRunningTaskMessage: async (taskId, message, behavior) => {
      queuedMessages.push({ taskId, message, behavior });
      return "queued";
    },
    onNotice: (notice) => voice.enqueueNotice(notice),
    onContextNote: (note) => voice.setContextNote(note),
  });

  voice = new VoiceRuntime({
    vault,
    audio: audio.port,
    connect: async () => {
      const socket = new MockVoiceSocket();
      sockets.push(socket);
      return socket;
    },
    onState: () => {},
    taskBridge: coordinator,
  });

  await voice.start();
  const s1 = sockets[0];
  const handshakeTools = s1.writes[0]?.session?.tools;
  check(
    Array.isArray(handshakeTools) &&
      handshakeTools.some((t: any) => t.name === "run_agent_task") &&
      handshakeTools.some((t: any) => t.name === "manage_agent_task"),
    "Doubao handshake did not expose both run_agent_task and manage_agent_task",
  );

  s1.push({ type: "session.created" });
  await wait(25);

  // 2a. Delegation acknowledges while the actual work is still unresolved.
  s1.push({
    type: "response.function_call_arguments.done",
    call_id: "call_slow_1",
    name: "run_agent_task",
    arguments: JSON.stringify({ prompt: "重构登录模块并跑单测" }),
  });
  await wait(20);
  check(Boolean(activeRun), "controlled task did not start");
  activeRun!.hooks.onStep({
    step: 2,
    phase: "tool",
    summary: "正在修改 AuthService 并运行测试",
    taskId: "rt_long_1",
  });

  const promotedPayload = readDoubaoToolOutput(s1.writes, "call_slow_1");
  check(
    promotedPayload.status === "running_in_background" &&
      promotedPayload.taskId === "vtask_1" &&
      promotedPayload.latestSummary === "starting",
    "long work did not immediately return its submission receipt",
  );

  for (const action of ["steer", "follow_up"]) {
    s1.push({
      type: "response.function_call_arguments.done",
      call_id: `call_${action}`,
      name: "manage_agent_task",
      arguments: JSON.stringify({ action, task_id: "vtask_1", message: `要求 ${action}` }),
    });
    await wait(20);
    const receipt = readDoubaoToolOutput(s1.writes, `call_${action}`);
    check(receipt.status === "queued" && receipt.taskId === "rt_long_1", "Pi queue receipt was not returned to voice");
  }
  check(
    JSON.stringify(queuedMessages) === JSON.stringify([
      { taskId: "rt_long_1", message: "要求 steer", behavior: "steer" },
      { taskId: "rt_long_1", message: "要求 follow_up", behavior: "followUp" },
    ]),
    "voice did not route supplemental messages to the active Pi task",
  );

  // Assistant acknowledges the request and starts speaking while work continues.
  s1.push({ type: "response.output_audio.started", response_id: "r_ack" });
  s1.push({
    type: "response.output_audio.delta",
    response_id: "r_ack",
    delta: Buffer.alloc(960).toString("base64"),
  });
  await wait(35);
  check(voice.snapshot().phase === "speaking", "session did not enter speaking");

  // Query status via manage_agent_task while running, and verify concurrent run_agent_task returns busy.
  s1.push({
    type: "response.function_call_arguments.done",
    call_id: "call_status_1",
    name: "manage_agent_task",
    arguments: JSON.stringify({ action: "status" }),
  });
  s1.push({
    type: "response.function_call_arguments.done",
    call_id: "call_busy_1",
    name: "run_agent_task",
    arguments: JSON.stringify({ prompt: "再跑一个任务" }),
  });
  await wait(30);
  const statusPayload = readDoubaoToolOutput(s1.writes, "call_status_1");
  check(
    statusPayload.taskId === "rt_long_1" &&
      statusPayload.state === "running" &&
      statusPayload.latestSummary === "正在修改 AuthService 并运行测试",
    "manage_agent_task(status) did not return live step progress",
  );
  const busyPayload = readDoubaoToolOutput(s1.writes, "call_busy_1");
  check(
    busyPayload.status === "busy",
    "concurrent run_agent_task did not return busy",
  );

  // Background task finishes WHILE LULU is actively speaking -> notice MUST stay queued!
  activeRun!.resolve({
    answer: "已完成 **AuthService** 重构，单测 `pnpm test` 全部通过。",
    taskId: "rt_long_1",
  });
  activeRun = undefined;
  await wait(35);
  check(
    !s1.writes.some((w) => w.type === "speech_text_buffer.commit"),
    "proactive notice interrupted active assistant speech before WHEN_IDLE",
  );

  // Finish assistant speech stream and drain native playback -> WHEN_IDLE triggers proactive speech!
  s1.push({ type: "response.output_audio.done", response_id: "r_ack" });
  s1.push({ type: "response.done", response: { id: "r_ack" } });
  audio.setQueuedPlaybackMs(0);
  await wait(45);

  const speechCommit = s1.writes.find((w) => w.type === "speech_text_buffer.commit");
  check(
    Boolean(speechCommit) &&
      speechCommit!.text.includes("已完成 AuthService 重构，单测 pnpm test 全部通过。") &&
      !speechCommit!.text.includes("**") &&
      !speechCommit!.text.includes("`"),
    "Doubao WHEN_IDLE did not commit sanitized speech_text_buffer.commit",
  );
  check(
    voice.snapshot().transcript === speechCommit!.text,
    "Doubao proactive speech did not sync local transcript",
  );
  check(
    s1.writes.some(
      (w) =>
        w.type === "session.update" &&
        typeof w.session?.instructions === "string" &&
        w.session.instructions.includes("[Background Task Receipt (rt_long_1, completed)]"),
    ),
    "Doubao proactive speech did not sync background task receipt into session instructions",
  );

  // 2c. Detached survival across endSession() (auto-sleep to standby):
  s1.push({ type: "response.done", response: { id: "r_notice_done" } });
  await wait(20);
  s1.push({
    type: "response.function_call_arguments.done",
    call_id: "call_survive_1",
    name: "run_agent_task",
    arguments: JSON.stringify({ prompt: "整理整周会议纪要" }),
  });
  await wait(90);
  check(coordinator.hasActiveTask, "detached task was not active");
  voice.endSession();
  await wait(30);
  check(
    voice.snapshot().phase === "standby" &&
      cancelCalls === 0 &&
      coordinator.hasActiveTask,
    "voice.endSession() killed an active background task instead of detaching cleanly",
  );
  activeRun!.resolve({
    answer: "会议纪要已归档到 docs/weekly.md。",
    taskId: "rt_survive_2",
  });
  activeRun = undefined;
  await wait(25);

  // Re-opening a new session after standby carries the background task receipt in initial handshake!
  await voice.start({ fromWakeWord: true });
  const s2 = sockets[1];
  check(
    typeof s2.writes[0]?.session?.instructions === "string" &&
      s2.writes[0].session.instructions.includes(
        "[Background Task Receipt (rt_survive_2, completed)]",
      ),
    "new session after standby lost detached background task receipt",
  );
  s2.push({ type: "session.created" });
  await wait(30);
  check(s2.writes.some((w) => w.type === "speech_text_buffer.commit" &&
    w.text === "会议纪要已归档到 docs/weekly.md。"),
    "result completed during standby was not delivered on the next voice connection");
  s2.push({ type: "response.done", response: { id: "r_resumed_notice" } });
  await wait(15);
  check(s2.writes.filter((w) => w.type === "speech_text_buffer.commit").length === 1,
    "resumed result was delivered more than once");

  // A result waiting behind user speech survives ending the connection before delivery.
  s2.push({
    type: "response.function_call_arguments.done",
    call_id: "call_pending_result",
    name: "run_agent_task",
    arguments: JSON.stringify({ prompt: "查一下明天的会议" }),
  });
  await wait(20);
  s2.push({ type: "input_audio_buffer.speech_started" });
  await wait(15);
  activeRun!.resolve({ answer: "明天上午十点开会。", taskId: "rt_pending_result" });
  activeRun = undefined;
  await wait(15);
  check(!s2.writes.some((w) => w.type === "speech_text_buffer.commit" &&
    w.text === "明天上午十点开会。"), "result interrupted user speech");
  voice.endSession();
  await wait(0);
  await voice.start();
  // End this connection during handshake; its pending notices must survive as well.
  voice.endSession();
  await wait(0);
  await voice.start();
  const s4 = sockets[3];
  s4.push({ type: "session.created" });
  await wait(30);
  check(s4.writes.filter((w) => w.type === "speech_text_buffer.commit" &&
    w.text === "明天上午十点开会。").length === 1,
    "queued result was lost across a speaking or connecting session ending");
  voice.close();

}
