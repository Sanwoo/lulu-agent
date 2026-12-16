import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserActionRef } from "@lulu/contracts";
import type {
  ClientEvent,
  HomeControl,
  StartupSnapshot,
} from "../../shared/protocol/index.js";
import {
  ClientSession,
  type ClientSessionOptions,
} from "../../quickjs-host/client/session.js";
import type { ClientCommandHandlers } from "../../quickjs-host/client/commands.js";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const SNAPSHOT = {} as StartupSnapshot;

function fixture(overrides: Partial<ClientCommandHandlers> = {}) {
  let id = 0;
  const detached: Array<{ generation: string; releaseCalibration: boolean }> = [];
  const session = new ClientSession({
    runtimeUiSessionId: "ui_runtime",
    captureSnapshot: () => SNAPSHOT,
    onAttach: () => undefined,
    onDetach: (generation, releaseCalibration) => detached.push({ generation, releaseCalibration }),
    handlers: overrides as ClientCommandHandlers,
    now: () => NOW,
    newId: () => `id_${++id}`,
  });
  return { session, detached };
}

function action(uiSessionId: string, timestamp = NOW): UserActionRef {
  return {
    event_id: "tap_1",
    ui_session_id: uiSessionId,
    kind: "tap",
    captured_at: new Date(timestamp).toISOString(),
    expires_at: new Date(timestamp + 10_000).toISOString(),
  };
}

async function attach(session: ClientSession) {
  return JSON.parse(await session.dispatch('{"type":"attach"}')) as {
    generation: string;
    uiSessionId: string;
    snapshot: StartupSnapshot;
  };
}

const malformedCommands: Array<{ type: string; command: Record<string, unknown> }> = [
  { type: "face.presence", command: {} },
  { type: "voice.presence", command: {} },
  { type: "voice.control", command: { input: { type: "preview" } } },
  { type: "preferences.update", command: {} },
  { type: "schedule.control", command: { input: { type: "enable", id: "rule" } } },
  { type: "schedule.runs", command: {} },
  { type: "schedule.preview", command: {} },
  { type: "schedule.clearFocus", command: {} },
  { type: "schedule.snapshot", command: { generation: 42 } },
  { type: "schedule.cancelInteraction", command: {} },
  { type: "home.presence", command: {} },
  { type: "home.control", command: { input: { type: "camera.open" } } },
  { type: "home.refresh", command: { generation: 42 } },
  { type: "plugin.control", command: { input: { id: "plugin" } } },
  { type: "plugin.snapshots", command: { generation: 42 } },
  { type: "plugin.calibration", command: {} },
  { type: "agent.send", command: {} },
  { type: "agent.stop", command: {} },
  { type: "agent.message", command: {} },
  { type: "agent.respond", command: {} },
  { type: "agent.newConversation", command: { generation: 42 } },
  { type: "agent.adoptConversation", command: {} },
  { type: "models.refresh", command: {} },
  { type: "models.save", command: {} },
  { type: "models.select", command: {} },
  { type: "models.remove", command: {} },
  { type: "models.oauth.start", command: {} },
  { type: "models.oauth.callback", command: {} },
  { type: "models.oauth.cancel", command: {} },
  { type: "oauth.callback", command: {} },
  { type: "tasks.page", command: {} },
  { type: "tasks.details", command: {} },
];

describe("mobile client session", () => {
  it("attaches, replaces the previous generation and ends its event reader", async () => {
    const { session, detached } = fixture();
    const first = await attach(session);
    assert.deepEqual(first.snapshot, SNAPSHOT);
    assert.notEqual(first.generation, first.uiSessionId);

    const waiting = session.dispatch(JSON.stringify({ type: "events", generation: first.generation }));
    const second = await attach(session);
    assert.equal(await waiting, "null");
    assert.deepEqual(detached, [{ generation: first.generation, releaseCalibration: false }]);

    await assert.rejects(
      session.dispatch(JSON.stringify({ type: "snapshot", generation: first.generation })),
      (error: unknown) => (error as { stage?: string }).stage === "client.generation"
        && (error as { code?: string }).code === "ERR_STALE_CLIENT",
    );
    assert.deepEqual(JSON.parse(await session.dispatch(JSON.stringify({
      type: "snapshot", generation: second.generation,
    }))), SNAPSHOT);
  });

  it("keeps one event reader and coalesces replaceable state", async () => {
    const { session } = fixture();
    const { generation } = await attach(session);
    const face = (expression: string) => ({ type: "face", state: { expression } }) as unknown as ClientEvent;
    const firstRead = session.dispatch(JSON.stringify({ type: "events", generation }));
    await assert.rejects(
      session.dispatch(JSON.stringify({ type: "events", generation })),
      (error: unknown) => (error as { stage?: string }).stage === "client.events"
        && (error as { code?: string }).code === "ERR_CONCURRENT_EVENT_READ",
    );
    session.publish(face("first"));
    assert.equal((JSON.parse(await firstRead) as { state: { expression: string } }).state.expression, "first");

    session.publish(face("first"));
    session.publish(face("second"));
    const queuedRead = session.dispatch(JSON.stringify({ type: "events", generation }));
    await assert.rejects(
      session.dispatch(JSON.stringify({ type: "events", generation })),
      (error: unknown) => (error as { stage?: string }).stage === "client.events"
        && (error as { code?: string }).code === "ERR_CONCURRENT_EVENT_READ",
    );
    const queued = JSON.parse(await queuedRead) as { state: { expression: string } };
    assert.equal(queued.state.expression, "second");
  });

  it("validates and normalizes UI actions once before invoking a handler", async () => {
    let received = 0;
    let runtimeAction: UserActionRef | undefined;
    const { session } = fixture({
      "voice.control": command => {
        received++;
        runtimeAction = command.action;
        return null;
      },
    });
    const { generation, uiSessionId } = await attach(session);

    await session.dispatch(JSON.stringify({
      type: "voice.control", generation, input: { type: "end" }, action: action(uiSessionId),
    }));
    assert.equal(received, 1);
    assert.equal(runtimeAction?.ui_session_id, "ui_runtime");

    await assert.rejects(session.dispatch(JSON.stringify({
      type: "voice.control", generation, input: { type: "end" }, action: action("ui_other"),
    })), (error: unknown) => (error as { stage?: string }).stage === "client.action"
      && (error as { code?: string }).code === "ERR_STALE_UI_ACTION");

    await assert.rejects(session.dispatch(JSON.stringify({
      type: "voice.control", generation, input: { type: "end" }, action: action(uiSessionId, NOW - 31_000),
    })), (error: unknown) => {
      const failure = error as Error & { stage?: string; code?: string; cause?: Error };
      return failure.stage === "client.action" && failure.code === "ERR_STALE_UI_ACTION"
        && /expired|invalid timestamps/.test(failure.cause?.message ?? "");
    });
    assert.equal(received, 1);
  });

  it("accepts a preview command with an empty voice id so the provider default applies", async () => {
    const inputs: unknown[] = [];
    const { session } = fixture({
      "voice.control": command => {
        inputs.push(command.input);
        return null;
      },
    });
    const { generation, uiSessionId } = await attach(session);

    await session.dispatch(JSON.stringify({
      type: "voice.control", generation, input: { type: "preview", voiceId: "" }, action: action(uiSessionId),
    }));
    assert.deepEqual(inputs, [{ type: "preview", voiceId: "" }]);
  });

  it("rejects manual voice start, restart, and wake controls", async () => {
    let received = 0;
    const { session } = fixture({
      "voice.control": () => {
        received++;
        return null;
      },
    });
    const { generation, uiSessionId } = await attach(session);

    for (const input of [{ type: "start" }, { type: "restart" }, { type: "wake", enabled: true }]) {
      await assert.rejects(session.dispatch(JSON.stringify({
        type: "voice.control", generation, input, action: action(uiSessionId),
      })), (error: unknown) => (error as { stage?: string }).stage === "client.command"
        && (error as { code?: string }).code === "ERR_INVALID_MOBILE_COMMAND");
    }
    assert.equal(received, 0);
  });

  it("delivers deep-link OAuth callbacks to the bridge without a UI action", async () => {
    let delivered = "";
    const { session } = fixture({
      "oauth.callback": command => {
        delivered = command.url;
        return null;
      },
    });
    const { generation } = await attach(session);
    assert.equal(await session.dispatch(JSON.stringify({
      type: "oauth.callback", generation, url: "lulu://oauth/callback?code=abc&state=state-1",
    })), "null");
    assert.equal(delivered, "lulu://oauth/callback?code=abc&state=state-1");
    await assert.rejects(session.dispatch(JSON.stringify({ type: "oauth.callback", generation, url: "" })),
      (error: unknown) => (error as { stage?: string }).stage === "client.command"
        && (error as { code?: string }).code === "ERR_INVALID_MOBILE_COMMAND");
  });

  it("rejects direct action commands that omit their action before dispatch", async () => {
    let received = 0;
    const { session } = fixture({
      "voice.control": () => {
        received++;
        return null;
      },
    });
    const { generation } = await attach(session);

    await assert.rejects(session.dispatch(JSON.stringify({
      type: "voice.control", generation, input: { type: "end" },
    })), (error: unknown) => (error as { stage?: string }).stage === "client.command"
      && (error as { code?: string }).code === "ERR_UI_ACTION_REQUIRED"
      && /voice\.control/.test((error as Error).message));
    assert.equal(received, 0);
  });

  it("rejects malformed control commands and preserves unclassified handler causes", async () => {
    let controls = 0;
    const handlerFailure = new TypeError("schedule state is unavailable");
    const { session } = fixture({
      "schedule.control": () => {
        controls++;
        return null;
      },
      "home.refresh": () => { throw handlerFailure; },
      "agent.respond": () => { throw new Error("agent.respond must not run without an answer"); },
    });
    const { generation, uiSessionId } = await attach(session);
    const fresh = action(uiSessionId);

    for (const input of [undefined, {}]) {
      await assert.rejects(session.dispatch(JSON.stringify({
        type: "schedule.control", generation, action: fresh, ...(input === undefined ? {} : { input }),
      })), (error: unknown) => (error as { stage?: string }).stage === "client.command"
        && (error as { code?: string }).code === "ERR_INVALID_MOBILE_COMMAND"
        && /schedule\.control/.test((error as Error).message));
    }
    assert.equal(controls, 0);

    await assert.rejects(session.dispatch(JSON.stringify({
      type: "agent.respond", generation, taskId: "task", interactionId: "interaction",
    })), (error: unknown) => (error as { stage?: string }).stage === "client.command"
      && (error as { code?: string }).code === "ERR_INVALID_MOBILE_COMMAND");

    await assert.rejects(session.dispatch(JSON.stringify({ type: "home.refresh", generation })), (error: unknown) => {
      const failure = error as Error & { stage?: string; code?: string; cause?: unknown };
      return failure.stage === "client.command" && failure.code === "ERR_MOBILE_COMMAND_FAILED"
        && failure.cause === handlerFailure;
    });
  });

  it("rejects every malformed known command before it reaches a handler", async () => {
    let calls = 0;
    // 每个已知命令类型都登记一个记录器；签名由 ClientCommandHandlers 约束。
    const handlers = Object.fromEntries(malformedCommands.map(({ type }) => [type, () => {
      calls++;
      return null;
    }])) as unknown as ClientCommandHandlers;
    const { session } = fixture(handlers);
    const { generation } = await attach(session);

    for (const { type, command } of malformedCommands) {
      const raw = command.generation === undefined ? { ...command, generation } : command;
      await assert.rejects(session.dispatch(JSON.stringify({ type, ...raw })), (error: unknown) => {
        const failure = error as Error & { stage?: string; code?: string };
        return failure.stage === "client.command"
          && failure.code === "ERR_INVALID_MOBILE_COMMAND"
          && failure.message.includes(type);
      });
    }
    assert.equal(calls, 0);
  });

  it("rejects missing or malformed generations on every session command", async () => {
    const { session } = fixture();
    for (const type of ["detach", "events", "snapshot"]) {
      for (const generation of [undefined, "", 42]) {
        const command = generation === undefined ? { type } : { type, generation };
        await assert.rejects(session.dispatch(JSON.stringify(command)), (error: unknown) => {
          const failure = error as Error & { stage?: string; code?: string };
          return failure.stage === "client.command" && failure.code === "ERR_INVALID_MOBILE_COMMAND";
        });
      }
    }
  });

  it("normalizes only allowed-once interaction approvals and keeps questions action-free", async () => {
    const answers: unknown[] = [];
    const { session } = fixture({
      "agent.respond": command => {
        answers.push(command.answer);
        return null;
      },
    });
    const { generation, uiSessionId } = await attach(session);
    const approval = action(uiSessionId);

    await session.dispatch(JSON.stringify({
      type: "agent.respond", generation, taskId: "task", interactionId: "interaction",
      answer: { outcome: "allowed-once", userAction: approval },
    }));
    assert.deepEqual(answers[0], { outcome: "allowed-once", userAction: { ...approval, ui_session_id: "ui_runtime" } });

    await session.dispatch(JSON.stringify({
      type: "agent.respond", generation, taskId: "task", interactionId: "question",
      answer: { answers: [{ id: "choice", selected: ["yes"] }] },
    }));
    assert.deepEqual(answers[1], { answers: [{ id: "choice", selected: ["yes"] }] });
    await assert.rejects(session.dispatch(JSON.stringify({
      type: "agent.respond", generation, taskId: "task", interactionId: "approval",
      answer: { outcome: "allowed-once" },
    })), (error: unknown) => (error as { stage?: string }).stage === "client.command"
      && (error as { code?: string }).code === "ERR_UI_ACTION_REQUIRED");
  });

  it("owns camera and calibration intent sequencing", async () => {
    const { session, detached } = fixture({
      "home.control": (command, context) => {
        if (command.input.type === "camera.open") context.claimCameraSequence(command.input.sequence);
        return null;
      },
      "plugin.calibration": (command, context) => {
        if (!context.claimCalibrationSequence(command.sequence)) return null;
        context.setCalibrationOwner(command.open ? context.generation : undefined);
        return { open: command.open };
      },
    });
    const first = await attach(session);
    const camera = (sequence: number) => JSON.stringify({
      type: "home.control", generation: first.generation,
      input: { type: "camera.open", did: "camera", sequence } satisfies HomeControl,
      action: action(first.uiSessionId),
    });
    await session.dispatch(camera(1));
    await assert.rejects(session.dispatch(camera(1)),
      (error: unknown) => (error as { code?: string }).code === "ERR_STALE_CAMERA_PREVIEW");

    const calibration = (sequence: number, open: boolean) => JSON.stringify({
      type: "plugin.calibration", generation: first.generation, sequence, open,
      action: action(first.uiSessionId),
    });
    await session.dispatch(calibration(1, true));
    assert.equal(JSON.parse(await session.dispatch(calibration(1, true))), null);

    const second = await attach(session);
    assert.deepEqual(detached, [{ generation: first.generation, releaseCalibration: true }]);
    assert.equal(JSON.parse(await session.dispatch(JSON.stringify({
      type: "plugin.calibration", generation: second.generation, sequence: 1, open: true,
      action: action(second.uiSessionId),
    }))).open, true);
  });

  it("serializes handler results and preserves failure details", async () => {
    const { session } = fixture({
      "home.refresh": () => ({ ok: true }),
      "tasks.page": () => undefined,
      "tasks.details": () => { throw Object.assign(new Error("details failed"), { stage: "tasks.details", code: "ERR_DETAILS" }); },
    });
    const { generation } = await attach(session);
    assert.equal(await session.dispatch(JSON.stringify({ type: "home.refresh", generation })), '{"ok":true}');
    assert.equal(await session.dispatch(JSON.stringify({ type: "tasks.page", generation, offset: 0 })), "null");
    await assert.rejects(session.dispatch(JSON.stringify({ type: "tasks.details", generation, taskId: "task" })),
      (error: unknown) => (error as { stage?: string }).stage === "tasks.details"
        && (error as { code?: string }).code === "ERR_DETAILS"
        && (error as Error).message === "details failed");
    for (const type of ["missing.command", "constructor", "toString", "hasOwnProperty"]) {
      await assert.rejects(session.dispatch(JSON.stringify({ type })),
        (error: unknown) => (error as { stage?: string }).stage === "client.command"
          && (error as { code?: string }).code === "ERR_UNKNOWN_MOBILE_COMMAND");
    }
    for (const raw of ["{", "null", "[]", "{\"type\":1}"]) {
      await assert.rejects(session.dispatch(raw),
        (error: unknown) => (error as { stage?: string }).stage === "client.command"
          && (error as { code?: string }).code === "ERR_INVALID_MOBILE_COMMAND");
    }
  });
});
