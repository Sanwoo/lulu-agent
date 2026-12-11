import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import type { PluginManifest } from "../../business/plugins/core/contracts.js";
import {
  assembleSignedLuluPackage,
  computePayloadSha256Hex,
  serializeCanonicalLuluPayload,
  verifyLuluPackage,
} from "../../business/plugins/core/package-loader.js";
import { PluginKernelError } from "../../shared/plugin-failure.js";

test(".lupkg Ed25519 package loader verifies OpenSSL/RFC 8032 signatures and rejects tampering, untrusted keys, and incompatible APIs", async () => {
  const trustedKeyPair = generateKeyPairSync("ed25519");
  const attackerKeyPair = generateKeyPairSync("ed25519");

  const trustedPem = trustedKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const trustedDer = new Uint8Array(
    trustedKeyPair.publicKey.export({ type: "spki", format: "der" }),
  );
  const trustedRaw32 = trustedDer.subarray(12, 44);

  const baseManifest: PluginManifest = {
    id: "smart-follow-cat",
    version: "1.0.0",
    minHostApiVersion: 3,
    category: "persona_expression",
    icon: "heart",
    name: { "zh-CN": "粘人小猫伴随", "en-US": "Sticky Cat Companion" },
    summary: { "zh-CN": "识别主人持续面向伴随", "en-US": "Faces and follows user like a cat" },
    author: { name: "LULU Community", verified: true },
    permissions: ["face.control"],
  };

  const validPkg = assembleSignedLuluPackage({
    manifest: baseManifest,
    runtimeEntry: "export default function createCatPlugin() { return { start: async () => {} }; }",
    uiEntry: "export const SettingsView = () => null;",
    keyId: "lulu-marketplace-root-2026",
    signPayload: (payload) => new Uint8Array(sign(null, payload, trustedKeyPair.privateKey)),
  });

  // 1. Valid package verifies across PEM, SPKI DER, and raw 32-byte public key formats
  for (const keyMaterial of [trustedPem, trustedDer, trustedRaw32]) {
    const verified = await verifyLuluPackage(JSON.stringify(validPkg), {
      trustedKeys: { "lulu-marketplace-root-2026": keyMaterial },
    });
    assert.equal(verified.manifest.id, "smart-follow-cat");
    assert.equal(verified.manifest.version, "1.0.0");
  }

  // 2. 1-byte archive corruption (without recomputing sha256) fails with ERR_LUPKG_INTEGRITY_MISMATCH
  const corruptedArchive = {
    ...validPkg,
    runtimeEntry: `${validPkg.runtimeEntry}\n// tampered`,
  };
  await assert.rejects(
    async () =>
      await verifyLuluPackage(corruptedArchive, {
        trustedKeys: { "lulu-marketplace-root-2026": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_INTEGRITY_MISMATCH",
  );

  // 3. Escalated permission in manifest WITH recomputed sha256 fails Ed25519 verification (ERR_LUPKG_SIGNATURE_INVALID)
  const forgedManifest: PluginManifest = {
    ...baseManifest,
    permissions: ["face.control", "camera.front"],
  };
  const forgedPayload = serializeCanonicalLuluPayload({
    manifest: forgedManifest,
    runtimeEntry: validPkg.runtimeEntry,
    uiEntry: validPkg.uiEntry,
  });
  const forgedPkg = {
    ...validPkg,
    manifest: forgedManifest,
    sha256: computePayloadSha256Hex(forgedPayload),
  };
  await assert.rejects(
    async () =>
      await verifyLuluPackage(forgedPkg, {
        trustedKeys: { "lulu-marketplace-root-2026": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_SIGNATURE_INVALID",
  );

  // 4. Signed by wrong private key or unknown keyId fails deterministically
  const wrongKeyPkg = assembleSignedLuluPackage({
    manifest: baseManifest,
    runtimeEntry: validPkg.runtimeEntry,
    keyId: "lulu-marketplace-root-2026",
    signPayload: (payload) => new Uint8Array(sign(null, payload, attackerKeyPair.privateKey)),
  });
  await assert.rejects(
    async () =>
      await verifyLuluPackage(wrongKeyPkg, {
        trustedKeys: { "lulu-marketplace-root-2026": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_SIGNATURE_INVALID",
  );
  await assert.rejects(
    async () =>
      await verifyLuluPackage(validPkg, {
        trustedKeys: { "other-key-id": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_UNTRUSTED_KEY",
  );

  // 5. Future minHostApiVersion: 99 fails with ERR_LUPKG_HOST_API_INCOMPATIBLE
  const futurePkg = assembleSignedLuluPackage({
    manifest: { ...baseManifest, minHostApiVersion: 99 },
    runtimeEntry: validPkg.runtimeEntry,
    keyId: "lulu-marketplace-root-2026",
    signPayload: (payload) => new Uint8Array(sign(null, payload, trustedKeyPair.privateKey)),
  });
  await assert.rejects(
    async () =>
      await verifyLuluPackage(futurePkg, {
        trustedKeys: { "lulu-marketplace-root-2026": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_HOST_API_INCOMPATIBLE",
  );

  // 6. Prototype key lookup hardening (`keyId: "toString"` rejects with ERR_LUPKG_UNTRUSTED_KEY, not TypeError)
  const protoKeyPkg = { ...validPkg, keyId: "toString" };
  await assert.rejects(
    async () =>
      await verifyLuluPackage(protoKeyPkg, {
        trustedKeys: { "lulu-marketplace-root-2026": trustedPem },
      }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_LUPKG_UNTRUSTED_KEY",
  );

  // 7. Canonical payload serialization prevents NUL-byte field boundary collisions and distinguishes `uiEntry: undefined` vs `""`
  const nulPayloadA = serializeCanonicalLuluPayload({
    manifest: baseManifest,
    runtimeEntry: "a\0b",
    uiEntry: "c",
  });
  const nulPayloadB = serializeCanonicalLuluPayload({
    manifest: baseManifest,
    runtimeEntry: "a",
    uiEntry: "b\0c",
  });
  assert.notEqual(
    computePayloadSha256Hex(nulPayloadA),
    computePayloadSha256Hex(nulPayloadB),
  );

  const omittedUiPayload = serializeCanonicalLuluPayload({
    manifest: baseManifest,
    runtimeEntry: validPkg.runtimeEntry,
  });
  const emptyUiPayload = serializeCanonicalLuluPayload({
    manifest: baseManifest,
    runtimeEntry: validPkg.runtimeEntry,
    uiEntry: "",
  });
  assert.notEqual(
    computePayloadSha256Hex(omittedUiPayload),
    computePayloadSha256Hex(emptyUiPayload),
  );
});
