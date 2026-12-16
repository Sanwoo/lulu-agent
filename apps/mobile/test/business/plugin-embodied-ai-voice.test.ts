import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RobotFaceController } from "@lulu/runtime/face";
import { DualLoopAiBus } from "../../business/plugins/core/ai-bus.js";
import type { PluginDefinition } from "../../business/plugins/core/contracts.js";
import { createEffectScope } from "../../business/plugins/core/effect-scope.js";
import {
  FaceDriverHub,
  uint8ArrayToBase64,
} from "../../business/plugins/core/embodied-drivers.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import { createOpenAiRealtimeProtocol } from "../../business/voice/protocol.js";
import { createVoiceTools } from "../../business/voice/tools/index.js";
import {
  VoiceRuntime,
  type VoiceAudioPort,
  type VoiceSocket,
} from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";
import { createMemoryVault, manifestFactory } from "../helpers/factories.js";

const makeManifest = manifestFactory({ category: "vision_motion", icon: "eye", author: { name: "Test" } });
const makeVault = createMemoryVault;

test("DualLoopAiBus multimodal waterfall encodes ephemeral JPEG bytes cleanly and isolates slow assemblers", async () => {
  for (const sample of [
    new Uint8Array([]),
    new Uint8Array([0xff]),
    new Uint8Array([0xff, 0xd8]),
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0xff, 0xd9]),
  ]) {
    assert.equal(uint8ArrayToBase64(sample), Buffer.from(sample).toString("base64"));
  }

  const db = new DatabaseSync(":memory:");
  let visionCtx!: Parameters<PluginDefinition["create"]>[0];
  let slowCtx!: Parameters<PluginDefinition["create"]>[0];

  const host = new PluginHost(db, [
    {
      manifest: makeManifest("vision-frame", { permissions: ["ai.context"] }),
      initialState: () => ({}),
      create: (ctx) => {
        visionCtx = ctx;
        return {
          start: async () => {
            ctx.ai!.useTurnAssembler(async (draft, _signal, next) => {
              const updated = {
                ...draft,
                contextBlocks: [
                  ...draft.contextBlocks,
                  { pluginId: "vision-frame", priority: 90, text: "[Vision] Person centered at x=0.05" },
                ],
                ephemeralImages: [
                  ...draft.ephemeralImages,
                  {
                    pluginId: "vision-frame",
                    mimeType: "image/jpeg" as const,
                    bytes: new Uint8Array([0xff, 0xd8, 0x42, 0xff, 0xd9]),
                  },
                ],
              };
              return next(updated);
            });
          },
        };
      },
    },
    {
      manifest: makeManifest("slow-enricher", { permissions: ["ai.context"] }),
      initialState: () => ({}),
      create: (ctx) => {
        slowCtx = ctx;
        return {
          start: async () => {
            ctx.ai!.useTurnAssembler(async (draft, signal, next) => {
              await new Promise<void>((resolve) => {
                const t = setTimeout(resolve, 140);
                signal.addEventListener("abort", () => {
                  clearTimeout(t);
                  resolve();
                });
              });
              return next({
                ...draft,
                contextBlocks: [...draft.contextBlocks, { pluginId: "slow-enricher", priority: 50, text: "LATE" }],
              });
            });
          },
        };
      },
    },
  ]);

  await visionCtx.ensureStarted();
  await slowCtx.ensureStarted();

  // Voice channel (80ms budget) skips slow-enricher while preserving fast vision-frame
  const skippedVoice: string[] = [];
  const voiceDraft = await host.ai.assembleTurn({
    channel: "voice",
    userText: "Look at me",
    onAssemblerSkipped: (info) => skippedVoice.push(info.pluginId),
  });
  assert.deepEqual(skippedVoice, ["slow-enricher"]);
  assert.ok(voiceDraft.contextBlocks.some((b) => b.pluginId === "vision-frame"));
  assert.ok(!voiceDraft.contextBlocks.some((b) => b.pluginId === "slow-enricher"));

  // Task channel (1500ms budget) allows both assemblers and preserves ephemeral JPEG bytes
  const taskDraft = await host.ai.assembleTurn({
    channel: "task",
    userText: "Analyze desk scene",
  });
  assert.ok(taskDraft.contextBlocks.some((b) => b.pluginId === "vision-frame"));
  assert.ok(taskDraft.contextBlocks.some((b) => b.pluginId === "slow-enricher"));
  assert.equal(taskDraft.ephemeralImages.length, 1);
  assert.equal(
    uint8ArrayToBase64(taskDraft.ephemeralImages[0]!.bytes),
    Buffer.from([0xff, 0xd8, 0x42, 0xff, 0xd9]).toString("base64"),
  );

  await host.close();
});

test("VoiceRuntime & createVoiceTools enforce Fail-Closed tool guards, plugin context isolation, user-turn bail, and playback-synced speak()", async () => {
  // 1. Voice tool contribution + Fail-Closed guard verification
  const tools = createVoiceTools(
    {
      sessionId: "voice_sess_1",
      pluginTools: [
        {
          name: "tabletop_mark_target",
          description: "Record the chosen tabletop seat",
          parametersJsonSchema: {
            type: "object",
            properties: {
              seat: { type: "string", description: "Seat number" },
            },
            required: ["seat"],
          },
          execute: async (params) => ({ markedSeat: params.seat }),
        },
      ],
      evaluateToolCall: async ({ toolName, arguments: args }) => {
        if (toolName === "tabletop_mark_target" && args.seat === "deny") {
          return {
            decision: "deny",
            stage: "tabletop:action_freeze",
            code: "ERR_ACTION_FREEZE",
            reason: "Tabletop targets are locked during the silent phase",
          };
        }
        if (toolName === "tabletop_mark_target" && args.seat === "ask_seat") {
          return {
            decision: "ask",
            promptPayload: { reason: "Confirm seat" },
          };
        }
        return undefined;
      },
    },
    "SECRET_VOICE_KEY_123",
  );

  const markTool = tools.find((t) => t.name === "tabletop_mark_target")!;
  const deniedOut = await markTool.invoke({} as any, JSON.stringify({ seat: "deny" }));
  const deniedParsed = JSON.parse(String(deniedOut));
  assert.equal(deniedParsed.error.stage, "tabletop:action_freeze");
  assert.equal(deniedParsed.error.code, "ERR_ACTION_FREEZE");

  const askOut = await markTool.invoke({} as any, JSON.stringify({ seat: "ask_seat" }));
  const askParsed = JSON.parse(String(askOut));
  assert.equal(askParsed.error.code, "ERR_VOICE_TOOL_APPROVAL_REQUIRED");

  const okOut = await markTool.invoke({} as any, JSON.stringify({ seat: "3" }));
  assert.deepEqual(okOut, { markedSeat: "3" });

  // 2. Live VoiceRuntime: separate pluginContextNote, user_speech_stopped bail/waterfall, and speak() drain completion
  let audioState = "idle";
  let queuedPlaybackMs = 0;
  const audio: VoiceAudioPort = {
    beginWake: () => 0,
    startWake: async () => true,
    requestPermission: () => "granted",
    start: () => {
      audioState = "running";
    },
    setCaptureMode: () => {
      audioState = "running";
    },
    playReadyCue: () => {},
    stop: () => {
      audioState = "idle";
      queuedPlaybackMs = 0;
    },
    enqueue: () => {
      queuedPlaybackMs = 60;
    },
    clearPlayback: () => {
      queuedPlaybackMs = 0;
    },
    setMuted: () => {},
    drainCapture: () => [],
    status: () => ({
      state: audioState,
      permission: "granted",
      error: "",
      queuedPlaybackMs,
      captureMode: "conversation",
      wakeWord: "",
      kwsReady: true,
    }),
  };

  const writes: Record<string, any>[] = [];
  let reader: ((value: string | null) => void) | undefined;
  const incoming: string[] = [];
  let socketClosed = false;
  const socket: VoiceSocket = {
    read: () =>
      incoming.length
        ? Promise.resolve(incoming.shift()!)
        : socketClosed
          ? Promise.resolve(null)
          : new Promise((resolve) => {
              reader = resolve;
            }),
    write: async (raw) => {
      if (typeof raw === "string") {
        const msg = JSON.parse(raw);
        writes.push(msg);
        if (msg.type === "session.update" && writes.filter((w) => w.type === "session.update").length === 1) {
          pushServerEvent({ type: "session.updated", session: {} });
        }
      }
    },
    close: async () => {
      socketClosed = true;
      reader?.(null);
      reader = undefined;
    },
  };
  function pushServerEvent(payload: Record<string, unknown>) {
    const raw = JSON.stringify(payload);
    if (reader) {
      const r = reader;
      reader = undefined;
      r(raw);
    } else {
      incoming.push(raw);
    }
  }

  let bailNextTurn = false;
  const vault = makeVault();
  const voice = new VoiceRuntime({
    vault,
    protocol: createOpenAiRealtimeProtocol({ model: "gpt-realtime" }),
    audio,
    canAutoStandby: () => false,
    connect: async () => socket,
    onState: () => {},
    initialPluginContext: () => "[Plugin:tabletop Persona]\nYou are the Tabletop Referee.",
    evaluateVoiceUserTurn: async (text) => {
      if (bailNextTurn) {
        bailNextTurn = false;
        return {
          decision: "block",
          reason: "Silent phase rule",
          spokenReply: "静默阶段请保持安静。",
        };
      }
      if (text.includes("illegal")) {
        return { decision: "handled", spokenReply: "已记录手势。" };
      }
      return undefined;
    },
    assembleVoiceTurn: async (text) => ({
      channel: "voice",
      userText: text,
      contextBlocks: [{ pluginId: "tabletop", priority: 100, text: `[Waterfall] Heard: ${text}` }],
      ephemeralImages: [],
    }),
  });

  voice.selectProvider("openai");
  voice.configure("sk-test-openai-voice-123456");
  voice.setContextNote("[TaskReceipt] Timer ready");

  await voice.start();
  await wait(40);

  // Verify initial session.update preserves BOTH plugin persona AND task receipt context!
  const firstUpdate = writes.find((w) => w.type === "session.update");
  assert.ok(firstUpdate);
  const initialInstructions = String(firstUpdate.session?.instructions ?? "");
  assert.ok(initialInstructions.includes("[Plugin:tabletop Persona]"));
  assert.ok(initialInstructions.includes("[TaskReceipt] Timer ready"));

  // Updating task context note does NOT erase plugin persona!
  voice.setContextNote("[TaskReceipt] Updated receipt", true);
  await wait(30);
  const latestUpdate = [...writes].reverse().find((w) => w.type === "session.update");
  assert.ok(String(latestUpdate?.session?.instructions ?? "").includes("[Plugin:tabletop Persona]"));
  assert.ok(String(latestUpdate?.session?.instructions ?? "").includes("[TaskReceipt] Updated receipt"));

  // Verify `speak()` waits for hardware playback drain before resolving `{ completed: true }`
  let speakResolved = false;
  const speakPromise = voice.speak({ spokenText: "本轮行动开始", delivery: "when_idle" }).then((res) => {
    speakResolved = true;
    return res;
  });

  await wait(30);
  assert.equal(speakResolved, false, "speak() must not resolve before audio finishes draining");

  const pcmChunk = Buffer.alloc(960, 1).toString("base64");
  pushServerEvent({ type: "response.created", response: { id: "resp_speak_1" } });
  pushServerEvent({
    type: "response.output_audio.delta",
    response_id: "resp_speak_1",
    item_id: "item_1",
    content_index: 0,
    delta: pcmChunk,
  });
  pushServerEvent({
    type: "response.output_audio.done",
    response_id: "resp_speak_1",
    item_id: "item_1",
    content_index: 0,
  });
  pushServerEvent({ type: "response.done", response: { id: "resp_speak_1" } });

  await wait(45);
  assert.equal(speakResolved, false, "speak() must wait while hardware queuedPlaybackMs > 0");

  // Hardware drains queuedPlaybackMs -> 0
  queuedPlaybackMs = 0;
  const speakResult = await speakPromise;
  assert.deepEqual(speakResult, { completed: true });

  // Verify `speak()` interrupted mid-playback resolves `{ completed: false, interruptedReason: "manual" }`
  const interruptedSpeakPromise = voice.speak({
    spokenText: "轮到你了，请选择行动目标……",
    delivery: "when_idle",
  });
  await wait(30);
  pushServerEvent({ type: "response.created", response: { id: "resp_speak_2" } });
  pushServerEvent({
    type: "response.output_audio.delta",
    response_id: "resp_speak_2",
    item_id: "item_2",
    content_index: 0,
    delta: pcmChunk,
  });
  await wait(30);
  voice.interrupt("manual");
  const interruptedResult = await interruptedSpeakPromise;
  assert.equal(interruptedResult.completed, false);
  assert.equal(interruptedResult.interruptedReason, "manual");

  // Acknowledge cancel so session returns cleanly to waiting_user
  pushServerEvent({ type: "response.done", response: { id: "resp_speak_2", status: "cancelled" } });
  await wait(30);

  // Verify `user_speech_stopped` waterfall injects per-turn context within budget
  pushServerEvent({ type: "input_audio_buffer.speech_started" });
  pushServerEvent({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "我准备行动",
  });
  pushServerEvent({ type: "input_audio_buffer.speech_stopped" });
  await wait(40);
  const waterfallUpdate = [...writes].reverse().find((w) => w.type === "session.update");
  assert.ok(String(waterfallUpdate?.session?.instructions ?? "").includes("[Waterfall] Heard: 我准备行动"));

  // Verify `user_speech_stopped` bail guard short-circuits and triggers spokenReply
  bailNextTurn = true;
  const writesBeforeBail = writes.length;
  pushServerEvent({ type: "input_audio_buffer.speech_started" });
  pushServerEvent({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "提前查看",
  });
  pushServerEvent({ type: "input_audio_buffer.speech_stopped" });
  await wait(40);
  const newWrites = writes.slice(writesBeforeBail);
  assert.ok(
    newWrites.some(
      (w) =>
        w.type === "conversation.item.create" &&
        JSON.stringify(w).includes("静默阶段请保持安静。"),
    ),
    "Bail guard spokenReply must be dispatched proactively",
  );

  // Verify repeated identical utterances ("提前查看", "提前查看") still evaluate on subsequent turns
  pushServerEvent({ type: "response.done", response: { id: "resp_guard_ack", status: "completed" } });
  await wait(30);
  bailNextTurn = true;
  const writesBeforeRepeat = writes.length;
  pushServerEvent({ type: "input_audio_buffer.speech_started" });
  pushServerEvent({ type: "input_audio_buffer.speech_stopped" });
  // Physical VAD stop alone must NOT prematurely trigger bail on stale transcript before final ASR
  await wait(25);
  assert.equal(
    writes.slice(writesBeforeRepeat).some((w) => w.type === "conversation.item.create"),
    false,
    "Physical VAD speech_stopped before transcriptionFinal must not evaluate stale utterance",
  );
  pushServerEvent({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "提前查看",
  });
  await wait(40);
  assert.ok(
    writes
      .slice(writesBeforeRepeat)
      .some(
        (w) =>
          w.type === "conversation.item.create" &&
          JSON.stringify(w).includes("静默阶段请保持安静。"),
      ),
    "Repeated identical utterance on a subsequent turn must still evaluate",
  );

  voice.close();
});

test("Review regressions: recipe validation and tool deactivation", async () => {
  const controller = new RobotFaceController();
  const faceHub = new FaceDriverHub();
  faceHub.attachController(controller);

  const scope = createEffectScope("plugin:test.reg");
  const faceCap = faceHub.createCapability(
    makeManifest("test.reg", {
      permissions: ["face.control", "face.register", "stage.ui"],
    }),
    scope,
  );
  assert.ok(faceCap);

  // 1. Reject NaN / invalid glyphs in dynamic recipe, while supporting dotted plugin IDs (e.g. test.reg)
  assert.throws(
    () =>
      faceCap.registerExpression("nan_eye", {
        eyes: [
          { w: Number.NaN },
          { w: 1 },
        ],
      }),
    (err: unknown) => (err as { code?: string }).code === "ERR_INVALID_FACE_RECIPE",
  );
  assert.throws(
    () =>
      faceCap.registerExpression("bad_glyph", {
        eyes: [
          { shape: "pill" },
          { shape: "pill" },
        ],
        glyphs: [{ k: "not_a_real_glyph" as never }],
      }),
    (err: unknown) => (err as { code?: string }).code === "ERR_INVALID_FACE_RECIPE",
  );
  const validDottedId = faceCap.registerExpression("valid_scan", {
    eyes: [{ w: 1.05 }, { w: 1.05 }],
    glyphs: [{ k: "scan_trails" }],
  });
  assert.equal(validDottedId, "plugin:test.reg:valid_scan");

  // 2. Reject unknown expression with structured ERR_FACE_UNKNOWN_EXPRESSION
  const lease = faceCap.acquireLease("foreground_stage");
  assert.throws(
    () => lease.setExpression("plugin:ghost:missing"),
    (err: unknown) => (err as { code?: string }).code === "ERR_FACE_UNKNOWN_EXPRESSION",
  );
  await scope.dispose();
  controller.dispose();

  // 3. Disposing a plugin contribution scope mid-session invalidates captured voiceTool execute() & voice waterfall omits duplicate ambient persona
  const bus = new DualLoopAiBus(() => null);
  const aiScope = createEffectScope("plugin:dyn.tool");
  const aiCap = bus.createScopedCapability(
    makeManifest("dyn.tool", {
      permissions: ["ai.tools", "ai.context"],
    }),
    aiScope,
  )!;
  aiCap.usePersonaOverlay({
    mode: "append_rules",
    instructions: "Keep replies concise.",
  });
  aiCap.useContribution({
    voiceTools: [
      {
        name: "ping_stage",
        description: "Ping stage",
        parametersJsonSchema: { type: "object", properties: {} },
        execute: async () => "pong",
      },
    ],
  });

  const voiceDraft = await bus.assembleTurn({ channel: "voice", userText: "hello" });
  assert.equal(
    voiceDraft.contextBlocks.some((b) => b.text.includes("Keep replies concise.")),
    false,
    "Voice assembleTurn must not duplicate ambient persona already present in pluginContextNote",
  );
  const taskDraft = await bus.assembleTurn({ channel: "task", userText: "hello" });
  assert.equal(
    taskDraft.contextBlocks.some((b) => b.text.includes("Keep replies concise.")),
    true,
    "Task assembleTurn must still include ambient persona",
  );

  const capturedTool = bus.voiceTools()[0]!;
  const toolCtx = { sessionId: "s1", signal: new AbortController().signal };
  assert.equal(await capturedTool.execute({}, toolCtx), "pong");
  await aiScope.dispose();
  await assert.rejects(
    () => capturedTool.execute({}, toolCtx),
    (err: unknown) => (err as { code?: string }).code === "ERR_PLUGIN_TOOL_INACTIVE",
  );
});

