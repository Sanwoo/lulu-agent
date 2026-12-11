import { test } from "node:test";
import { verifyVoiceRuntime } from "./voice-runtime-fixtures.js";

test("voice runtime streams capture, playback and preview without leaking turns", verifyVoiceRuntime);
