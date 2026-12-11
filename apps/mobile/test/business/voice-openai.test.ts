import { test } from "node:test";
import { verifyOpenAiVoiceRuntime, verifyVoiceTraceFinalization } from "./voice-openai-fixtures.js";

test("OpenAI realtime voice keeps per-provider credentials", verifyOpenAiVoiceRuntime);
test("voice traces finalize on session end and close", verifyVoiceTraceFinalization);
