import { Buffer } from "node:buffer";
import {
  VoiceRuntime,
  VoiceTaskCoordinator,
  type VoiceTaskRunHooks,
} from "../../business/voice/index.js";
import { createOpenAiRealtimeProtocol } from "@lulu/runtime/voice";
import { wait } from "../helpers/async.js";
import { MockVoiceSocket, check, createMockAudio } from "../helpers/voice-async.js";

export async function verifyOpenAiAsyncTasks() {
  // 3. OpenAI Realtime: acknowledgement, interaction notices, speech gating, and cancellation.
  const openAiSlots = new Map<string, string>([
    ["voice", JSON.stringify({ apiKeys: { openai: "sk-test-openai" } })],
  ]);
  const openAiVault = {
    get: (key: string) => openAiSlots.get(key) ?? "",
    set: (key: string, value: string) => {
      openAiSlots.set(key, value);
    },
    remove: (key: string) => {
      openAiSlots.delete(key);
    },
  };
  const openAiAudio = createMockAudio();
  const openAiSockets: MockVoiceSocket[] = [];
  let openAiRun:
    | {
        hooks: VoiceTaskRunHooks;
        resolve: (value: { answer: string; taskId?: string }) => void;
        reject: (error: Error) => void;
      }
    | undefined;
  let openAiCancels = 0;

  let openAiVoice!: VoiceRuntime;
  const openAiCoordinator = new VoiceTaskCoordinator({
    defaultLanguage: () => "en-US",
    runTask: async (_prompt, hooks) =>
      new Promise((resolve, reject) => {
        openAiRun = { hooks, resolve, reject };
      }),
    cancelRunningTask: async () => {
      openAiCancels++;
      return true;
    },
    onNotice: (notice) => openAiVoice.enqueueNotice(notice),
    onContextNote: (note) => openAiVoice.setContextNote(note),
  });

  openAiVoice = new VoiceRuntime({
    vault: openAiVault,
    audio: openAiAudio.port,
    canAutoStandby: () => false,
    protocol: createOpenAiRealtimeProtocol({ model: "gpt-realtime" }),
    connect: async () => {
      const socket = new MockVoiceSocket();
      openAiSockets.push(socket);
      return socket;
    },
    onState: () => {},
    taskBridge: openAiCoordinator,
  });

  await openAiVoice.start();
  const os = openAiSockets[0];
  os.push({ type: "session.created" });
  os.push({ type: "session.updated", session: { id: "sess_oa" } });
  await wait(25);

  // 3a. Submission acknowledges first; an approval arrives through the notice channel once.
  os.push({
    type: "response.function_call_arguments.done",
    call_id: "oa_call_1",
    name: "run_agent_task",
    arguments: JSON.stringify({ prompt: "Deploy preview build" }),
  });
  await wait(15);
  openAiRun!.hooks.onStep({
    step: 1,
    phase: "approval",
    summary: "Awaiting shell deployment approval",
    taskId: "rt_oa_1",
    interaction: {
      id: "ix_approve_1",
      kind: "approval",
      details: { command: "pnpm deploy" },
    },
  });
  await wait(25);
  const approvalToolReply = os.writes.find(
    (w) => w.type === "conversation.item.create" && w.item?.call_id === "oa_call_1",
  );
  const approvalPayload = JSON.parse(approvalToolReply?.item?.output ?? "{}");
  check(
    approvalPayload.status === "running_in_background" &&
      approvalPayload.taskId === "vtask_1",
    "submission waited for the approval rather than acknowledging immediately",
  );
  os.push({ type: "response.done", response: { id: "r_oa_1" } });
  await wait(25);
  check(
    os.writes.filter(
      (w) => w.type === "conversation.item.create" && w.item?.role === "user" &&
        JSON.stringify(w.item).includes("permission on screen"),
    ).length === 1,
    "approval was not delivered exactly once after acknowledgement",
  );
  os.push({ type: "response.done", response: { id: "r_approval_notice" } });
  await wait(20);

  // 3b. A question arriving during user speech waits for the conversation to become idle.
  os.push({ type: "input_audio_buffer.speech_started" });
  await wait(15);
  openAiRun!.hooks.onStep({
    step: 2,
    phase: "question",
    summary: "Select target environment",
    taskId: "rt_oa_1",
    interaction: {
      id: "ix_question_2",
      kind: "question",
      details: {},
    },
  });
  await wait(25);
  check(
    !os.writes.some(
      (w) =>
        w.type === "conversation.item.create" &&
        w.item?.role === "user" &&
        JSON.stringify(w.item).includes("quick question on screen"),
    ),
    "proactive notice interrupted user_speaking on OpenAI",
  );

  // User speech turns out to be noise / transcription failed -> returns to waiting_user -> notice flushes!
  os.push({ type: "conversation.item.input_audio_transcription.failed" });
  await wait(30);
  const oaNoticeItem = os.writes.find(
    (w) =>
      w.type === "conversation.item.create" &&
      w.item?.role === "user" &&
      JSON.stringify(w.item).includes("quick question on screen"),
  );
  check(
    Boolean(oaNoticeItem) &&
      JSON.stringify(oaNoticeItem).includes("quick question on screen"),
    "OpenAI WHEN_IDLE did not flush queued interaction notice after user speech ended",
  );
  check(
    os.writes.filter((w) => w.type === "response.create").length >= 2,
    "OpenAI proactive notice did not trigger response.create",
  );
  os.push({ type: "response.done", response: { id: "r_oa_notice" } });
  await wait(20);

  // 3c. manage_agent_task(cancel) cancels the task and suppresses late completion/failure notices.
  const noticesBeforeCancel = os.writes.filter(
    (w) =>
      w.type === "conversation.item.create" &&
      w.item?.role === "user" &&
      JSON.stringify(w.item).includes("[Background Task Update]"),
  ).length;
  os.push({
    type: "response.function_call_arguments.done",
    call_id: "oa_cancel_1",
    name: "manage_agent_task",
    arguments: JSON.stringify({ action: "cancel", task_id: "rt_oa_1" }),
  });
  await wait(30);
  const cancelReply = os.writes.find(
    (w) => w.type === "conversation.item.create" && w.item?.call_id === "oa_cancel_1",
  );
  const cancelPayload = JSON.parse(cancelReply?.item?.output ?? "{}");
  check(
    cancelPayload.cancelled === true &&
      cancelPayload.taskId === "rt_oa_1" &&
      openAiCancels === 1,
    "manage_agent_task(cancel) did not cancel active task",
  );
  os.push({ type: "response.done", response: { id: "r_oa_cancel_done" } });
  openAiRun!.reject(new Error("aborted"));
  await wait(35);
  const noticesAfterCancel = os.writes.filter(
    (w) =>
      w.type === "conversation.item.create" &&
      w.item?.role === "user" &&
      JSON.stringify(w.item).includes("[Background Task Update]"),
  ).length;
  check(
    noticesAfterCancel === noticesBeforeCancel,
    "cancelled background task still emitted a failure notice",
  );

  // An unconfirmed runtime cancellation must leave the task visible until it finishes.
  let finishUnconfirmed!: (value: { answer: string; taskId: string }) => void;
  const unconfirmedNotices: string[] = [];
  const unconfirmed = new VoiceTaskCoordinator({
    runTask: () => new Promise((resolve) => { finishUnconfirmed = resolve; }),
    cancelRunningTask: async () => false,
    onNotice: (notice) => unconfirmedNotices.push(notice.spokenText),
  });
  const unconfirmedSubmission = await unconfirmed.submit("查看今天的日程");
  await wait(0);
  const unconfirmedCancellation = await unconfirmed.cancel(unconfirmedSubmission.taskId);
  check(!unconfirmedCancellation.cancelled, "unconfirmed cancellation was reported as successful");
  check(
    unconfirmed.hasActiveTask &&
      unconfirmed.inspect(unconfirmedSubmission.taskId)?.state === "running",
    "unconfirmed cancellation hid a still-running task",
  );
  finishUnconfirmed({ answer: "今天有两场会议。", taskId: "rt_unconfirmed_1" });
  await wait(0);
  check(
    unconfirmed.inspect("rt_unconfirmed_1")?.state === "completed" &&
      unconfirmedNotices.length === 1,
    "unconfirmed cancellation suppressed the completed task notice",
  );

  // 3d. Rapid tool reply race: response.done for the function-call turn itself OR during user_speaking must NOT flush noticeQueue prematurely.
  os.push({ type: "input_audio_buffer.speech_started" });
  await wait(15);
  openAiVoice.enqueueNotice({
    id: "oa_race_notice_1",
    spokenText: "Queued notice waiting for clean idle turn.",
  });
  // Late response.done during user_speaking must NOT flush noticeQueue!
  os.push({ type: "response.done", response: { id: "r_stale_prev" } });
  await wait(20);
  check(
    !os.writes.some((w) => JSON.stringify(w).includes("Queued notice waiting for clean idle turn.")),
    "late response.done during user_speaking flushed notice prematurely",
  );
  os.push({ type: "input_audio_buffer.speech_stopped" });
  os.push({
    type: "response.function_call_arguments.done",
    response_id: "r_tool_turn",
    call_id: "oa_status_race_1",
    name: "manage_agent_task",
    arguments: JSON.stringify({ action: "status" }),
  });
  await wait(25);
  // Tool reply already emitted response.create for the post-tool response; now r_tool_turn's own response.done arrives!
  const createsBeforeToolDone = os.writes.filter((w) => w.type === "response.create").length;
  os.push({ type: "response.done", response: { id: "r_tool_turn" } });
  await wait(25);
  check(
    os.writes.filter((w) => w.type === "response.create").length === createsBeforeToolDone &&
      !os.writes.some((w) => JSON.stringify(w).includes("Queued notice waiting for clean idle turn.")),
    "function-call turn's own response.done collided with post-tool response by flushing noticeQueue",
  );
  // Once the post-tool response `r_post_tool` finishes, the queued notice flushes cleanly!
  os.push({ type: "response.done", response: { id: "r_post_tool" } });
  await wait(30);
  check(
    os.writes.some((w) => JSON.stringify(w).includes("Queued notice waiting for clean idle turn.")),
    "queued notice did not flush after post-tool response completed",
  );
  os.push({ type: "response.done", response: { id: "r_race_notice_done" } });
  await wait(20);

  openAiVoice.close();

}
