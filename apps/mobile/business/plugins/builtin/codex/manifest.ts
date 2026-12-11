import type { PluginManifest } from "../../../../shared/plugin-api/index.js";

export const codexManifest: PluginManifest = {
  id: "codex",
  version: "1.1.0",
  // Uses only host API v3 surfaces; keep the floor lower than the current host.
  minHostApiVersion: 3,
  category: "productivity",
  icon: "code",
  name: {
    "zh-CN": "Codex",
    "en-US": "Codex",
  },
  summary: {
    "zh-CN": "代码编写、任务委派与云端执行",
    "en-US": "Code authoring, task delegation & cloud execution",
  },
  author: {
    name: "Lulu",
    verified: true,
  },
  permissions: ["ai.tools", "ai.intercept", "linux.exec", "network.https"],
  activation: "on_demand",
};
