import { readFileSync } from "node:fs";

/**
 * Android 15+ 的 16 KB 页设备要求每个 `PT_LOAD` 段按 16 KB 对齐。
 *
 * 同时支持 32/64 位小端 ELF；sherpa 与 iSH 两处产物都走这一份检查。
 */
export function checkElfAlignment(path) {
  const data = readFileSync(path);
  if (data.toString("ascii", 1, 4) !== "ELF" || data[5] !== 1) {
    throw new Error(`Invalid little-endian ELF: ${path}`);
  }
  const is64 = data[4] === 2;
  const offset = is64 ? Number(data.readBigUInt64LE(32)) : data.readUInt32LE(28);
  const size = data.readUInt16LE(is64 ? 54 : 42);
  const count = data.readUInt16LE(is64 ? 56 : 44);
  for (let i = 0; i < count; i++) {
    const program = offset + i * size;
    if (data.readUInt32LE(program) !== 1) continue;
    const align = is64 ? Number(data.readBigUInt64LE(program + 48)) : data.readUInt32LE(program + 28);
    if (align < 16384) throw new Error(`Android ELF PT_LOAD requires 16 KB alignment: ${path}`);
  }
}
