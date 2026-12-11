import {
  createAgentSession,
  SessionManager,
  SettingsManager,
  ModelRuntime,
  DefaultResourceLoader,
} from "@earendil-works/pi-coding-agent";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
  InMemoryCredentialStore,
  resolveTranscript,
} from "@earendil-works/pi-ai";
import fs from "node:fs";
import { assert, equal } from "./assert.js";
const cwd = "/workspace/sdk";
fs.mkdirSync(cwd, { recursive: true });
const faux = fauxProvider();
const runtime = await ModelRuntime.create({
  credentials: new InMemoryCredentialStore(),
  modelsPath: null,
  refreshOnCreate: false,
});
runtime.registerNativeProvider(faux.provider);
const settings = SettingsManager.inMemory({
  compaction: { enabled: false },
  retry: { enabled: false },
});
const loader = new DefaultResourceLoader({
  cwd,
  agentDir: "/home/sdk-agent",
  settingsManager: settings,
  noExtensions: true,
  noThemes: true,
});
await loader.reload();
// Frontmatter 由自写的 YAML 子集解析：这里覆盖嵌套 metadata、流式序列和块标量三种写法。
fs.mkdirSync(`${cwd}/.pi/skills/sdk-skill`, { recursive: true });
fs.writeFileSync(
  `${cwd}/.pi/skills/sdk-skill/SKILL.md`,
  [
    "---",
    "name: sdk-skill",
    "description: |",
    "  Exercise the SDK skill loader.",
    "  Keep both lines.",
    "metadata:",
    "  owner: lulu",
    '  revision: "3"',
    "allowed-tools: [Read, Grep]",
    "---",
    "SDK_SKILL_BODY",
    "",
  ].join("\n"),
);
await loader.reload();
const loadedSkills = loader.getSkills();
assert(
  loadedSkills.diagnostics.length === 0,
  JSON.stringify(loadedSkills.diagnostics),
);
const sdkSkill = loadedSkills.skills.find((skill) => skill.name === "sdk-skill");
assert(sdkSkill, JSON.stringify(loadedSkills.skills.map((s) => s.name)));
equal(
  sdkSkill.description,
  "Exercise the SDK skill loader.\nKeep both lines.\n",
);
const sessionManager = SessionManager.create(cwd, "/workspace/sdk-sessions");
const { session } = await createAgentSession({
  cwd,
  agentDir: "/home/sdk-agent",
  modelRuntime: runtime,
  model: faux.getModel(),
  settingsManager: settings,
  resourceLoader: loader,
  sessionManager,
  tools: ["read", "write", "edit", "ls", "find", "grep", "bash"],
});
let calls = 0;
const steps: Array<[string, Record<string, unknown>]> = [
  ["write", { path: "sdk.txt", content: "original\n" }],
  ["read", { path: "sdk.txt" }],
  [
    "edit",
    { path: "sdk.txt", edits: [{ oldText: "original", newText: "updated" }] },
  ],
  ["ls", { path: "." }],
  ["find", { pattern: "*.txt" }],
  ["grep", { pattern: "updated", path: "." }],
  ["bash", { command: "cat sdk.txt | grep updated" }],
];
faux.setResponses([
  ...steps.map(([name, args], index) => (context: any) => {
    if (index > 0) {
      const previous = resolveTranscript(context, undefined).messages.at(-1);
      assert(
        previous?.role === "toolResult" && !previous.isError,
        JSON.stringify(previous),
      );
    }
    calls++;
    return fauxAssistantMessage(fauxToolCall(name, args), {
      stopReason: "toolUse",
    });
  }),
  (context: any) => {
    const previous = resolveTranscript(context, undefined).messages.at(-1);
    assert(
      previous?.role === "toolResult" && !previous.isError,
      JSON.stringify(previous),
    );
    return fauxAssistantMessage("SDK seven tools completed");
  },
]);
try {
  await session.prompt("Run all seven sandbox coding tools");
  const results = session.state.messages.filter(
    (message) => message.role === "toolResult",
  ) as any[];
  equal(calls, 7, JSON.stringify(results.at(-1)));
  equal(results.length, 7);
  for (const [index, expected] of [
    "wrote",
    "original",
    "replaced",
    "sdk.txt",
    "sdk.txt",
    "updated",
    "updated",
  ].entries()) {
    assert(
      !results[index].isError &&
        results[index].content.some(
          (item: any) => item.type === "text" && item.text.includes(expected),
        ),
      JSON.stringify(results[index]),
    );
  }
  equal(fs.readFileSync(`${cwd}/sdk.txt`, "utf8"), "updated\n");
  const file = sessionManager.getSessionFile();
  assert(file && fs.existsSync(file));
  const restored = SessionManager.open(file);
  assert(
    restored.buildSessionContext().messages.length >= 16,
    "SDK transcript should include tool rounds",
  );
} finally {
  session.dispose();
}
// 用户在 .pi/settings.json 里写了 npm 包源时，版本区间只影响包源解析与更新检查。
// App 的 semver stub 在这些位置返回“没有区间”，包源仍按上游流程尝试安装；沙箱没有
// npm，于是走上游的 install failure 分支并记一条 warning，会话本身照常完成加载。
const packagesCwd = "/workspace/sdk-packages";
fs.mkdirSync(`${packagesCwd}/.pi`, { recursive: true });
fs.writeFileSync(
  `${packagesCwd}/.pi/settings.json`,
  JSON.stringify({ packages: ["npm:unpublished-lulu-fixture@^1.2.3"] }),
);
const packagesLoader = new DefaultResourceLoader({
  cwd: packagesCwd,
  agentDir: "/home/sdk-agent",
  settingsManager: SettingsManager.create(packagesCwd, "/home/sdk-agent", {
    projectTrusted: true,
  }),
  noExtensions: true,
  noThemes: true,
});
await packagesLoader.reload();
const packagesResult = packagesLoader.getExtensions();
equal(packagesResult.errors.length, 0, JSON.stringify(packagesResult.errors));
const installWarning = (packagesResult.warnings ?? []).find((warning) =>
  warning.path === "npm:unpublished-lulu-fixture@^1.2.3",
);
assert(
  installWarning && /failed to install/.test(installWarning.warning),
  JSON.stringify(packagesResult.warnings),
);
console.log(
  "PASS pi-coding-agent@1.8.0 SDK: actual createAgentSession + ModelRuntime + DefaultResourceLoader, seven default tools and JSONL recovery",
);
