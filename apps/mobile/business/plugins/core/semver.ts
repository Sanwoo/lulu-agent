import { PluginKernelError } from "../../../shared/plugin-failure.js";

/**
 * 插件清单的版本区间实现。它服务的是 `versionRange` 字段（仓库内只有 `^1.0.0` /
 * `^1.1.0` / `^2.0.0` 这类写法），支持范围是：
 *
 * - 完整版本：`1.2.3`、`1.2.3-beta.1`
 * - 部分通配：`1`、`1.x`、`1.x.x`、`1.2`、`*`
 * - `^` / `~`，含缺位写法：`^1`、`^1.2`、`^0.0`、`~1`、`~1.2`
 * - 比较符：`>=` `<=` `>` `<` `=`，可用空格取交集、`||` 取并集
 *
 * 不支持的 npm 写法（`>=1`、`1.2 - 2.3.4`、`v1.2.3`）会抛
 * `ERR_PLUGIN_INVALID_SEMVER`。这是刻意的 fail-closed：清单校验会明确报错，
 * 而不是把不认识的范围静默解释成别的意思。需要扩展之前先确认真的有调用方。
 */

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
  readonly raw: string;
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

export function parseSemVer(version: string, pluginId?: string): SemVer {
  const trimmed = version.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) {
    throw new PluginKernelError({
      stage: "plugin.semver.parse",
      code: "ERR_PLUGIN_INVALID_SEMVER",
      pluginId,
      reason: `Invalid SemVer "${version}"`,
    });
  }
  const prerelease = match[4]
    // 数字 prerelease 按数值比较，字母段按字符串比较，符合 SemVer 的混合段规则。
    ? match[4].split(".").map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: trimmed,
  };
}

export function compareSemVer(aInput: SemVer | string, bInput: SemVer | string): -1 | 0 | 1 {
  const a = typeof aInput === "string" ? parseSemVer(aInput) : aInput;
  const b = typeof bInput === "string" ? parseSemVer(bInput) : bInput;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = typeof ai === "number";
    const bNum = typeof bi === "number";
    if (aNum && bNum) return ai < bi ? -1 : 1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(ai) < String(bi) ? -1 : 1;
  }
  return 0;
}

type Comparator = (target: SemVer) => boolean;

/** `1.x` / `1.2.*` 这类部分通配：把省略的部分按 npm 语义补成区间。
 *  `1` → `>=1.0.0 <2.0.0`，`1.2` → `>=1.2.0 <1.3.0`。
 *  数字部分与 `SEMVER_RE` 一样不接受前导零，`01.x` 继续走后面的语法错误分支。 */
const PARTIAL_RE = /^(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*]))?(?:\.(0|[1-9]\d*|[xX*]))?$/;

interface PartialVersion {
  readonly major: number;
  /** 省略或通配时为 undefined；`^`/`~` 的上界规则据此区分 `1`、`1.2`、`1.2.3`。 */
  readonly minor?: number;
  readonly patch?: number;
}

function parsePartialVersion(token: string): PartialVersion | undefined {
  const match = PARTIAL_RE.exec(token);
  if (!match) return undefined;
  const [majorRaw, minorRaw, patchRaw] = [match[1], match[2], match[3]];
  const wild = (value: string | undefined) =>
    value === undefined || value === "x" || value === "X" || value === "*";
  // npm 只允许通配出现在尾部：`1.x`、`1.x.x`、`x.x.x` 合法，`x.1`、`1.x.2` 是非法区间。
  // 通配之后若还有具体数字，返回 undefined 让调用方落到语法错误分支，而不是静默降级成
  // `1.x` 或 `*` —— 那会把不兼容的服务版本判成兼容。
  if (wild(majorRaw) && !(wild(minorRaw) && wild(patchRaw))) return undefined;
  if (wild(minorRaw) && !wild(patchRaw)) return undefined;
  if (wild(majorRaw)) return { major: NaN };
  const major = Number(majorRaw);
  if (wild(minorRaw)) return { major };
  const minor = Number(minorRaw);
  if (wild(patchRaw)) return { major, minor };
  return { major, minor, patch: Number(patchRaw) };
}

function parsePartialToken(token: string, pluginId?: string): Comparator[] | undefined {
  const version = parsePartialVersion(token);
  if (!version) return undefined;
  const { major, minor, patch } = version;
  if (Number.isNaN(major)) return [(v) => v.prerelease.length === 0];
  if (minor === undefined) return [(v) => v.major === major, (v) => v.prerelease.length === 0];
  if (patch === undefined) {
    return [
      (v) => v.major === major && v.minor === minor,
      (v) => v.prerelease.length === 0,
    ];
  }
  const exact = parseSemVer(`${major}.${minor}.${patch}`, pluginId);
  return [(v) => compareSemVer(v, exact) === 0];
}

/** `^1`、`~1.2` 在 npm 里分别等价于 `1.x`、`1.2.x`；下界补齐缺失位为 0，
 *  上界由第一个省略的位置决定：`^0` → `<1.0.0`、`^0.0` → `<0.1.0`、`~1` → `<2.0.0`。
 *  三个位置齐全时返回 undefined，交给下面原有的精确版本规则（`~1.2.3` 的下界是 1.2.3）。 */
function parsePartialPrefixed(
  prefix: "^" | "~",
  token: string,
  pluginId?: string,
): Comparator[] | undefined {
  const version = parsePartialVersion(token);
  if (!version || version.patch !== undefined) return undefined;
  // `^x` / `~*` 在 npm 里等价于 `*`。
  if (Number.isNaN(version.major)) return [(v) => v.prerelease.length === 0];
  const { major, minor, patch } = version;
  if (prefix === "~") {
    if (minor === undefined) {
      return [
        (v) => compareSemVer(v, parseSemVer(`${major}.0.0`, pluginId)) >= 0,
        (v) => v.prerelease.length === 0,
        (v) => compareSemVer(v, { major: major + 1, minor: 0, patch: 0, prerelease: [], raw: "" }) < 0,
      ];
    }
    const lower = parseSemVer(`${major}.${minor}.0`, pluginId);
    return [
      (v) => compareSemVer(v, lower) >= 0,
      (v) => v.prerelease.length === 0,
      (v) => compareSemVer(v, { major, minor: minor + 1, patch: 0, prerelease: [], raw: "" }) < 0,
    ];
  }
  let upper: SemVer;
  if (minor === undefined || major > 0) {
    upper = { major: major + 1, minor: 0, patch: 0, prerelease: [], raw: "" };
  } else if (minor > 0) {
    // `^0.x` 只允许兼容同 minor。
    upper = { major: 0, minor: minor + 1, patch: 0, prerelease: [], raw: "" };
  } else {
    // `^0.0` 视作 `0.0.x`，上界是 `0.1.0`。
    upper = { major: 0, minor: 1, patch: 0, prerelease: [], raw: "" };
  }
  const lower = parseSemVer(`${major}.${minor ?? 0}.0`, pluginId);
  return [
    (v) => compareSemVer(v, lower) >= 0,
    (v) => v.prerelease.length === 0,
    (v) => compareSemVer(v, upper) < 0,
  ];
}

function parseSingleToken(token: string, pluginId?: string): Comparator[] {
  if (token === "*" || token === "x" || token === "X") {
    // 通配范围不匹配 prerelease；只有显式带 prerelease 的比较器才允许预发布版本。
    return [(v) => v.prerelease.length === 0];
  }

  // `1.x` / `1.2.*` 在进入 `^` / `~` / 比较符分支前先按部分通配展开。
  if (!token.startsWith("^") && !token.startsWith("~") && !/^[><=]/.test(token)) {
    const partial = parsePartialToken(token, pluginId);
    if (partial) return partial;
  }

  if (token.startsWith("^")) {
    // `^1` / `^1.x` / `^0.2` 这类缺位或尾部通配写法按 npm 的上界规则展开。
    const partial = parsePartialPrefixed("^", token.slice(1), pluginId);
    if (partial) return partial;
    const base = parseSemVer(token.slice(1), pluginId);
    let upper: SemVer;
    if (base.major > 0) {
      upper = { major: base.major + 1, minor: 0, patch: 0, prerelease: [], raw: "" };
    } else if (base.minor > 0) {
      // 0.x 的 caret 只允许兼容同 minor，不能按主版本规则跨到 0.(minor+1)。
      upper = { major: 0, minor: base.minor + 1, patch: 0, prerelease: [], raw: "" };
    } else {
      // 0.0.x 只允许精确 patch 内的兼容版本。
      upper = { major: 0, minor: 0, patch: base.patch + 1, prerelease: [], raw: "" };
    }
    return [
      (v) => compareSemVer(v, base) >= 0,
      (v) => (v.prerelease.length > 0 ? v.major === base.major && v.minor === base.minor && v.patch === base.patch && base.prerelease.length > 0 : true),
      (v) => compareSemVer(v, upper) < 0,
    ];
  }

  if (token.startsWith("~")) {
    // `~1` / `~1.2` 同样按 npm 语义补齐缺位。
    const partial = parsePartialPrefixed("~", token.slice(1), pluginId);
    if (partial) return partial;
    const base = parseSemVer(token.slice(1), pluginId);
    const upper: SemVer = { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [], raw: "" };
    return [
      (v) => compareSemVer(v, base) >= 0,
      (v) => (v.prerelease.length > 0 ? v.major === base.major && v.minor === base.minor && v.patch === base.patch && base.prerelease.length > 0 : true),
      (v) => compareSemVer(v, upper) < 0,
    ];
  }

  const opMatch = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
  if (!opMatch) {
    throw new PluginKernelError({
      stage: "plugin.semver.range",
      code: "ERR_PLUGIN_INVALID_SEMVER_RANGE",
      pluginId,
      reason: `Invalid SemVer range token "${token}"`,
    });
  }
  const op = opMatch[1] ?? "=";
  const ref = parseSemVer(opMatch[2], pluginId);
  switch (op) {
    case ">=":
      return [(v) => compareSemVer(v, ref) >= 0];
    case "<=":
      return [(v) => compareSemVer(v, ref) <= 0];
    case ">":
      return [(v) => compareSemVer(v, ref) > 0];
    case "<":
      return [(v) => compareSemVer(v, ref) < 0];
    case "=":
    default:
      return [(v) => compareSemVer(v, ref) === 0];
  }
}

export function satisfiesSemVerRange(versionInput: SemVer | string, range: string, pluginId?: string): boolean {
  const version = typeof versionInput === "string" ? parseSemVer(versionInput, pluginId) : versionInput;
  const trimmed = range.trim();
  if (!trimmed) {
    throw new PluginKernelError({
      stage: "plugin.semver.range",
      code: "ERR_PLUGIN_INVALID_SEMVER_RANGE",
      pluginId,
      reason: "SemVer range must not be empty",
    });
  }

  const branches = trimmed.split("||").map((part) => part.trim()).filter(Boolean);
  if (branches.length === 0) return false;

  return branches.some((branch) => {
    // `||` 分支取并集，分支内空格分隔的比较器取交集。
    const tokens = branch.split(/\s+/).filter(Boolean);
    const comparators = tokens.flatMap((tok) => parseSingleToken(tok, pluginId));
    if (!comparators.every((fn) => fn(version))) return false;
    // npm 规则：带 prerelease 的版本只有在分支里存在「同 [major,minor,patch] 的预发布比较器」
    // 时才可满足。`>=1.0.0` 不该匹配 `2.0.0-alpha`，`^1.2.3-beta.1` 该匹配 `1.2.3-beta`。
    if (version.prerelease.length === 0) return true;
    return tokens.some((tok) => {
      const m = /^(?:\^|~|>=|<=|>|<|=)?(\d+)\.(\d+)\.(\d+)-/.exec(tok);
      return (
        m !== null &&
        Number(m[1]) === version.major &&
        Number(m[2]) === version.minor &&
        Number(m[3]) === version.patch
      );
    });
  });
}
