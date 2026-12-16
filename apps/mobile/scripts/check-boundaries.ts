import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const roots = ["business", "quickjs-host"];
const bootstrap = "business/bootstrap.ts";
const codeExtensions = /\.(?:ts|tsx|mts|cts)$/;
let violations = 0;

async function scan(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await scan(path);
      continue;
    }
    if (!codeExtensions.test(entry.name)) continue;
    const relativePath = relative(app, path).split("\\").join("/");
    const lines = (await readFile(path, "utf8")).split("\n");
    lines.forEach((line, index) => {
      if (line.includes("__lulu_")) {
        console.error(`${relativePath}:${index + 1}: direct bridge global is forbidden`);
        violations += 1;
      }
      if (line.includes("installNativeCompat") && relativePath !== bootstrap) {
        console.error(`${relativePath}:${index + 1}: installNativeCompat belongs in ${bootstrap}`);
        violations += 1;
      }
    });
  }
}

for (const root of roots) await scan(resolve(app, root));
if (violations) {
  console.error(`Boundary check failed with ${violations} violation(s)`);
  process.exit(1);
}
console.log(`PASS boundaries: ${roots.join(", ")} stay behind NativePorts`);
