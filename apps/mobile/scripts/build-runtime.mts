import { resolve } from "node:path";
import { buildBusinessBundle } from "./bundle-runtime.mjs";

const app = resolve(import.meta.dirname, "..");
// `--dev` marks a local development bundle and allows `LULU_DEBUG_TELEMETRY=1` to inject
// Langfuse credentials. Without it the bundle is treated as a release artifact.
const options = { release: !process.argv.includes("--dev") };
await buildBusinessBundle(resolve(app, "quickjs-host/entry.ts"), resolve(app, "generated/lulu-business.mjs"), options);
if (process.argv.includes("--test-network")) {
  await buildBusinessBundle(resolve(app, "host/tests/network-probe.ts"), resolve(app, "generated/network-probe.mjs"), options);
}
