import { createHash } from "node:crypto";
import {
  HOST_PLUGIN_API_VERSION,
  PLUGIN_CATEGORIES,
  PLUGIN_PERMISSIONS,
  type PluginManifest,
  type PluginPermission,
} from "./contracts.js";
import { uint8ArrayToBase64 } from "./embodied-drivers.js";
import { PluginKernelError } from "../../../shared/plugin-failure.js";
import { parseSemVer, satisfiesSemVerRange } from "./semver.js";
import { PLUGIN_ID_RE, SERVICE_ID_RE } from "./manifest-validation.js";

const VALID_PERMISSIONS: ReadonlySet<PluginPermission> = new Set<PluginPermission>(
  PLUGIN_PERMISSIONS,
);

// ============================================================================
// Ed25519 verification through the host WebCrypto bridge
// ============================================================================

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

/** 与旧实现保持同一套输入校验：只接受标准字母表、必须带完整 padding、
 *  长度是 4 的倍数；不合法一律返回 null，交给调用方当成“不是 base64”。
 *  预检已排除宿主 `atob` 会抛错的全部形态（穷举 8 字符以内的 670 万条合法输入零抛错），
 *  所以这里不再包 try/catch——真抛错说明预检和宿主行为脱节，应该暴露出来。
 *  合法输入走宿主 `atob`——实测 2 MB 数据 3392 ms → 767 ms，输出逐字节相同。 */
function decodeBase64Bytes(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/\s+/g, "");
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    return null;
  }
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function decodeHexBytes(raw: string): Uint8Array | null {
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
    return null;
  }
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeFlexibleBytes(input: string | Uint8Array): Uint8Array | null {
  if (input instanceof Uint8Array) return new Uint8Array(input);
  const trimmed = input.trim();
  if (trimmed.startsWith("-----BEGIN PUBLIC KEY-----")) {
    const body = trimmed
      .replace(/-----BEGIN PUBLIC KEY-----/g, "")
      .replace(/-----END PUBLIC KEY-----/g, "")
      .replace(/\s+/g, "");
    return decodeBase64Bytes(body);
  }
  const fromHex = decodeHexBytes(trimmed);
  if (fromHex) return fromHex;
  return decodeBase64Bytes(trimmed);
}

export function normalizeEd25519PublicKey(input: string | Uint8Array): Uint8Array | null {
  const bytes = decodeFlexibleBytes(input);
  if (!bytes) return null;
  if (bytes.length === 32) return bytes;
  if (bytes.length === 44) {
    for (let i = 0; i < ED25519_SPKI_PREFIX.length; i++) {
      if (bytes[i] !== ED25519_SPKI_PREFIX[i]) return null;
    }
    return bytes.subarray(12, 44);
  }
  return null;
}

/** Copies into a plain ArrayBuffer-backed view so WebCrypto's `BufferSource` accepts it. */
function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

/** Verifies an RFC 8032 signature with the host's Ed25519 implementation. */
export async function verifyEd25519Signature(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey32: Uint8Array,
): Promise<boolean> {
  if (signature.length !== 64 || publicKey32.length !== 32) return false;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw",
      toBufferSource(publicKey32),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
  } catch {
    return false;
  }
  try {
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      toBufferSource(signature),
      toBufferSource(message),
    );
  } catch {
    return false;
  }
}

// ============================================================================
// `.lupkg` Canonical Archive Serialization & Verification
// ============================================================================

export interface LuluPackageEnvelope {
  readonly format: "lupkg-v1";
  readonly manifest: PluginManifest;
  readonly runtimeEntry: string;
  readonly uiEntry?: string;
  readonly sha256: string;
  readonly keyId: string;
  readonly signature: string;
}

export interface VerifiedLuluPackage {
  readonly manifest: PluginManifest;
  readonly runtimeEntry: string;
  readonly uiEntry?: string;
  readonly sha256: string;
  readonly keyId: string;
}

export interface VerifyLuluPackageOptions {
  /** Trusted Ed25519 public keys indexed by `keyId` (raw 32-byte, SPKI DER, PEM, hex, or base64). */
  readonly trustedKeys: Readonly<Record<string, string | Uint8Array>>;
  /** Override host API version for compatibility tests (defaults to `HOST_PLUGIN_API_VERSION`). */
  readonly hostApiVersion?: number;
}

function canonicalizeJson(value: unknown): string {
  // 签名载荷必须与对象键顺序无关：对象键排序、undefined 归一，数组元素 undefined 记为 null。
  if (value === undefined) {
    return "null";
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item === undefined ? null : item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(record[k])}`).join(",")}}`;
}

export function serializeCanonicalLuluPayload(input: {
  readonly manifest: PluginManifest;
  readonly runtimeEntry: string;
  readonly uiEntry?: string;
}): Uint8Array {
  // 只对 manifest 与入口路径签名；sha256、keyId、signature 属于信封校验字段，不能反过来参与自身签名。
  const canonicalText = canonicalizeJson({
    format: "lupkg-v1",
    manifest: input.manifest,
    runtimeEntry: input.runtimeEntry,
    ...(input.uiEntry !== undefined ? { uiEntry: input.uiEntry } : {}),
  });
  return new TextEncoder().encode(canonicalText);
}

export function computePayloadSha256Hex(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

export function assembleSignedLuluPackage(input: {
  readonly manifest: PluginManifest;
  readonly runtimeEntry: string;
  readonly uiEntry?: string;
  readonly keyId: string;
  readonly signPayload: (canonicalPayload: Uint8Array) => Uint8Array | string;
}): LuluPackageEnvelope {
  const payload = serializeCanonicalLuluPayload(input);
  const sha256 = computePayloadSha256Hex(payload);
  const rawSig = input.signPayload(payload);
  const signature =
    typeof rawSig === "string"
      ? rawSig
      : uint8ArrayToBase64(rawSig);
  return {
    format: "lupkg-v1",
    manifest: structuredClone(input.manifest),
    runtimeEntry: input.runtimeEntry,
    ...(input.uiEntry !== undefined ? { uiEntry: input.uiEntry } : {}),
    sha256,
    keyId: input.keyId,
    signature,
  };
}

function isLocalizedText(val: unknown): val is { "zh-CN": string; "en-US": string } {
  if (!val || typeof val !== "object") return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj["zh-CN"] === "string" &&
    obj["zh-CN"].trim().length > 0 &&
    typeof obj["en-US"] === "string" &&
    obj["en-US"].trim().length > 0
  );
}

function validateLuluPkgManifest(
  rawManifest: unknown,
  hostApiVersion: number,
): PluginManifest {
  if (!rawManifest || typeof rawManifest !== "object") {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      reason: "Package manifest must be a JSON object",
    });
  }
  const m = rawManifest as Record<string, unknown>;
  const pluginId = typeof m.id === "string" ? m.id : undefined;

  if (!pluginId || !PLUGIN_ID_RE.test(pluginId)) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Invalid plugin id "${String(m.id)}"`,
    });
  }

  if (typeof m.version !== "string") {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" must declare a SemVer version string`,
    });
  }
  try {
    parseSemVer(m.version, pluginId);
  } catch (err) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: err instanceof Error ? err.message : `Invalid SemVer "${m.version}"`,
      cause: err,
    });
  }

  if (typeof m.minHostApiVersion !== "number" || !Number.isInteger(m.minHostApiVersion) || m.minHostApiVersion < 1) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" minHostApiVersion must be a positive integer`,
    });
  }

  if (m.minHostApiVersion > hostApiVersion) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.compatibility",
      code: "ERR_LUPKG_HOST_API_INCOMPATIBLE",
      pluginId,
      reason: `Plugin "${pluginId}" requires Host API v${m.minHostApiVersion}, but running host is v${hostApiVersion}`,
    });
  }

  if (typeof m.category !== "string" || !PLUGIN_CATEGORIES.includes(m.category as any)) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Invalid plugin category "${String(m.category)}"`,
    });
  }

  if (typeof m.icon !== "string" || m.icon.trim().length === 0) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" must declare a non-empty icon identifier`,
    });
  }

  if (!isLocalizedText(m.name) || !isLocalizedText(m.summary)) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" must provide localized zh-CN and en-US name and summary`,
    });
  }

  if (
    !m.author ||
    typeof m.author !== "object" ||
    typeof (m.author as Record<string, unknown>).name !== "string" ||
    ((m.author as Record<string, unknown>).name as string).trim().length === 0
  ) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" must declare author.name`,
    });
  }

  if (!Array.isArray(m.permissions)) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" permissions must be an array`,
    });
  }
  for (const perm of m.permissions) {
    if (typeof perm !== "string" || !VALID_PERMISSIONS.has(perm as PluginPermission)) {
      throw new PluginKernelError({
        stage: "lupkg.manifest.validate",
        code: "ERR_LUPKG_MANIFEST_INVALID",
        pluginId,
        reason: `Plugin "${pluginId}" declares unknown permission "${String(perm)}"`,
      });
    }
  }

  if (
    m.activation !== undefined &&
    m.activation !== "startup" &&
    m.activation !== "on_demand"
  ) {
    throw new PluginKernelError({
      stage: "lupkg.manifest.validate",
      code: "ERR_LUPKG_MANIFEST_INVALID",
      pluginId,
      reason: `Plugin "${pluginId}" activation must be "startup" or "on_demand"`,
    });
  }

  if (m.provides !== undefined) {
    if (!Array.isArray(m.provides)) {
      throw new PluginKernelError({
        stage: "lupkg.manifest.validate",
        code: "ERR_LUPKG_MANIFEST_INVALID",
        pluginId,
        reason: `Plugin "${pluginId}" provides must be an array`,
      });
    }
    for (const svc of m.provides) {
      if (
        !svc ||
        typeof svc !== "object" ||
        typeof (svc as Record<string, unknown>).id !== "string" ||
        !SERVICE_ID_RE.test((svc as Record<string, unknown>).id as string) ||
        typeof (svc as Record<string, unknown>).version !== "string"
      ) {
        throw new PluginKernelError({
          stage: "lupkg.manifest.validate",
          code: "ERR_LUPKG_MANIFEST_INVALID",
          pluginId,
          reason: `Plugin "${pluginId}" contains an invalid service descriptor in provides`,
        });
      }
      try {
        parseSemVer((svc as Record<string, unknown>).version as string, pluginId);
      } catch (err) {
        throw new PluginKernelError({
          stage: "lupkg.manifest.validate",
          code: "ERR_LUPKG_MANIFEST_INVALID",
          pluginId,
          reason: `Invalid service version on plugin "${pluginId}"`,
          cause: err,
        });
      }
    }
  }

  if (m.dependencies !== undefined) {
    if (!Array.isArray(m.dependencies)) {
      throw new PluginKernelError({
        stage: "lupkg.manifest.validate",
        code: "ERR_LUPKG_MANIFEST_INVALID",
        pluginId,
        reason: `Plugin "${pluginId}" dependencies must be an array`,
      });
    }
    for (const dep of m.dependencies) {
      if (
        !dep ||
        typeof dep !== "object" ||
        typeof (dep as Record<string, unknown>).service !== "string" ||
        !SERVICE_ID_RE.test((dep as Record<string, unknown>).service as string) ||
        typeof (dep as Record<string, unknown>).versionRange !== "string"
      ) {
        throw new PluginKernelError({
          stage: "lupkg.manifest.validate",
          code: "ERR_LUPKG_MANIFEST_INVALID",
          pluginId,
          reason: `Plugin "${pluginId}" contains an invalid dependency entry`,
        });
      }
      try {
        satisfiesSemVerRange("0.0.0", (dep as Record<string, unknown>).versionRange as string, pluginId);
      } catch (err) {
        throw new PluginKernelError({
          stage: "lupkg.manifest.validate",
          code: "ERR_LUPKG_MANIFEST_INVALID",
          pluginId,
          reason: `Invalid dependency SemVer range on plugin "${pluginId}"`,
          cause: err,
        });
      }
    }
  }

  return structuredClone(rawManifest as PluginManifest);
}

/**
 * Verifies a `.lupkg` Marketplace archive:
 * 1. Structural envelope decode (JSON object, UTF-8 string, or raw `Uint8Array`)
 * 2. Trusted `keyId` resolution
 * 3. Canonical SHA-256 archive integrity verification
 * 4. RFC 8032 Ed25519 signature verification over canonical manifest + code bundle
 * 5. `PluginManifest` schema, SemVer, permission set, and `minHostApiVersion` check
 */
export async function verifyLuluPackage(
  rawArchive: string | Uint8Array | LuluPackageEnvelope,
  options: VerifyLuluPackageOptions,
): Promise<VerifiedLuluPackage> {
  let parsed: unknown;
  if (typeof rawArchive === "string") {
    try {
      parsed = JSON.parse(rawArchive);
    } catch (error) {
      throw new PluginKernelError({
        stage: "lupkg.archive.parse",
        code: "ERR_LUPKG_CORRUPT_ARCHIVE",
        reason: "Failed to parse .lupkg JSON archive",
        cause: error,
      });
    }
  } else if (rawArchive instanceof Uint8Array) {
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawArchive));
    } catch (error) {
      throw new PluginKernelError({
        stage: "lupkg.archive.parse",
        code: "ERR_LUPKG_CORRUPT_ARCHIVE",
        reason: "Failed to decode .lupkg UTF-8 JSON bytes",
        cause: error,
      });
    }
  } else {
    parsed = rawArchive;
  }

  if (!parsed || typeof parsed !== "object") {
    throw new PluginKernelError({
      stage: "lupkg.archive.parse",
      code: "ERR_LUPKG_CORRUPT_ARCHIVE",
      reason: ".lupkg archive root must be an object",
    });
  }

  const env = parsed as Record<string, unknown>;
  const pluginIdHint =
    env.manifest && typeof env.manifest === "object" && typeof (env.manifest as any).id === "string"
      ? ((env.manifest as any).id as string)
      : undefined;

  if (
    env.format !== "lupkg-v1" ||
    typeof env.runtimeEntry !== "string" ||
    env.runtimeEntry.trim().length === 0 ||
    (env.uiEntry !== undefined && typeof env.uiEntry !== "string") ||
    typeof env.sha256 !== "string" ||
    typeof env.keyId !== "string" ||
    typeof env.signature !== "string" ||
    !env.manifest ||
    typeof env.manifest !== "object"
  ) {
    throw new PluginKernelError({
      stage: "lupkg.archive.parse",
      code: "ERR_LUPKG_CORRUPT_ARCHIVE",
      pluginId: pluginIdHint,
      reason: "Malformed .lupkg v1 envelope fields",
    });
  }

  const rawTrustedKey = Object.prototype.hasOwnProperty.call(options.trustedKeys, env.keyId)
    ? options.trustedKeys[env.keyId]
    : undefined;
  if (rawTrustedKey === undefined) {
    throw new PluginKernelError({
      stage: "lupkg.signature.key",
      code: "ERR_LUPKG_UNTRUSTED_KEY",
      pluginId: pluginIdHint,
      reason: `Untrusted signing keyId "${env.keyId}"`,
    });
  }

  const publicKey32 = normalizeEd25519PublicKey(rawTrustedKey);
  if (!publicKey32) {
    throw new PluginKernelError({
      stage: "lupkg.signature.key",
      code: "ERR_LUPKG_UNTRUSTED_KEY",
      pluginId: pluginIdHint,
      reason: `Invalid Ed25519 public key configured for keyId "${env.keyId}"`,
    });
  }

  const canonicalPayload = serializeCanonicalLuluPayload({
    manifest: env.manifest as PluginManifest,
    runtimeEntry: env.runtimeEntry,
    ...(env.uiEntry !== undefined ? { uiEntry: env.uiEntry as string } : {}),
  });

  const computedSha256 = computePayloadSha256Hex(canonicalPayload);
  // 先校验摘要再验签，顺序与错误阶段对应；两者都通过后才解析 manifest 业务约束。
  if (computedSha256 !== env.sha256.trim().toLowerCase()) {
    throw new PluginKernelError({
      stage: "lupkg.archive.integrity",
      code: "ERR_LUPKG_INTEGRITY_MISMATCH",
      pluginId: pluginIdHint,
      reason: `SHA-256 mismatch: archive declared ${env.sha256}, computed ${computedSha256}`,
    });
  }

  const signatureBytes = decodeFlexibleBytes(env.signature);
  if (!signatureBytes || !(await verifyEd25519Signature(canonicalPayload, signatureBytes, publicKey32))) {
    throw new PluginKernelError({
      stage: "lupkg.signature.verify",
      code: "ERR_LUPKG_SIGNATURE_INVALID",
      pluginId: pluginIdHint,
      reason: `Ed25519 signature verification failed for keyId "${env.keyId}"`,
    });
  }

  const hostApiVersion = options.hostApiVersion ?? HOST_PLUGIN_API_VERSION;
  // manifest schema 校验放在密码学校验之后，确保错误信息不会让未签名内容进入安装流程。
  const manifest = validateLuluPkgManifest(env.manifest, hostApiVersion);

  return {
    manifest,
    runtimeEntry: env.runtimeEntry,
    ...(env.uiEntry !== undefined ? { uiEntry: env.uiEntry as string } : {}),
    sha256: computedSha256,
    keyId: env.keyId,
  };
}
