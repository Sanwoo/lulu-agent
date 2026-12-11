import { test } from "node:test";
import { verifyAsyncVoiceTasks } from "./voice-async-task-fixtures.js";

test("voice conversation window runs async tasks without blocking capture", verifyAsyncVoiceTasks);
