import type { CliReceipt, PluginEvent } from "./plugin-api/index";

export interface PluginOutput {
  callId: string;
  stdout: string;
  stderr: string;
  receipt?: CliReceipt;
}

export interface PluginOutputBuffer {
  // 每个 callId 独立累积 stdout/stderr；完成后移入 last，避免未完成输出无限增长。
  inFlight: Record<string, PluginOutput>;
  last?: PluginOutput;
}

export function applyPluginOutput(previous: PluginOutputBuffer | undefined,
  event: Extract<PluginEvent, { type: "execution_output" | "execution_finished" }>): PluginOutputBuffer {
  const inFlight = { ...previous?.inFlight };
  if (event.type === "execution_finished") {
    const { receipt } = event;
    delete inFlight[receipt.id];
    return { inFlight, last: { callId: receipt.id, stdout: receipt.stdout, stderr: receipt.stderr, receipt } };
  }
  const output = inFlight[event.callId] ?? { callId: event.callId, stdout: "", stderr: "" };
  // 单条输出只保留尾部 16 KiB；插件应通过回执或文件传递大体量结果。
  inFlight[event.callId] = { ...output, [event.stream]: (output[event.stream] + event.text).slice(-16_384) };
  return { inFlight, last: previous?.last };
}
