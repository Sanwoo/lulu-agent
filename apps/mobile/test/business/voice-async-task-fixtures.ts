import { verifyAsyncVoiceTaskBasics, verifyReconnectedVoiceHistory } from "./voice-async-task-basics-fixtures.js";
import { verifyVoiceTaskCoordinatorFailures } from "./voice-async-task-coordinator-fixtures.js";
import { verifyDoubaoAsyncTasks } from "./voice-async-task-doubao-fixtures.js";
import { verifyDoubaoProtocolEdges } from "./voice-async-task-edge-fixtures.js";
import { verifyOpenAiAsyncTasks } from "./voice-async-task-openai-fixtures.js";

export async function verifyAsyncVoiceTasks() {
  await verifyReconnectedVoiceHistory();
  await verifyAsyncVoiceTaskBasics();
  await verifyDoubaoAsyncTasks();
  await verifyOpenAiAsyncTasks();
  await verifyVoiceTaskCoordinatorFailures();
  await verifyDoubaoProtocolEdges();
}
