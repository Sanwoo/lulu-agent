import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { VoiceConversationStore } from "../../business/voice/conversation-store.js";

test("voice conversations restore in order and stay bounded per logical session", () => {
  const database = new DatabaseSync(":memory:");
  const store = new VoiceConversationStore(database);
  try {
    store.save("session_a", [
      { role: "user", content: "打开台灯" },
      { role: "assistant", content: "已打开" },
    ]);
    store.save("session_b", [{ role: "user", content: "另一段对话" }]);

    assert.deepEqual(store.load("session_a"), [
      { role: "user", content: "打开台灯" },
      { role: "assistant", content: "已打开" },
    ]);
    assert.deepEqual(store.load("session_b"), [{ role: "user", content: "另一段对话" }]);

    const long = Array.from({ length: 100 }, (_, index) => ({
      role: (index % 2 ? "assistant" : "user") as "assistant" | "user",
      content: `turn-${index}`,
    }));
    store.save("session_a", long);
    assert.deepEqual(store.load("session_a").map(message => message.content), long.slice(-80).map(message => message.content));

    store.clear("session_a");
    assert.deepEqual(store.load("session_a"), []);

    store.save("session_a", [{ role: "user", content: "keep" }]);
    store.retainOnly("session_a");
    assert.deepEqual(store.load("session_b"), []);
    assert.deepEqual(store.load("session_a"), [{ role: "user", content: "keep" }]);
  } finally {
    database.close();
  }
});

test("voice conversation saves replace the previous image instead of duplicating turns", () => {
  const database = new DatabaseSync(":memory:");
  const store = new VoiceConversationStore(database);
  try {
    store.save("session", [{ role: "user", content: "first" }]);
    store.save("session", [{ role: "user", content: "first" }, { role: "assistant", content: "second" }]);
    assert.deepEqual(store.load("session"), [
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
    ]);
  } finally {
    database.close();
  }
});
