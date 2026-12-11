import assert from "node:assert/strict";
import test from "node:test";
import jsQR from "jsqr";
import { encodeQrMatrix } from "../ui/management/plugins/qr-matrix";

/** Rasterizes a module matrix with a 4-module quiet zone, then decodes it with jsQR. */
function decodeMatrix(matrix: readonly (readonly boolean[])[], scale = 8) {
  const quiet = 4;
  const side = (matrix.length + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const row = Math.floor(y / scale) - quiet;
      const column = Math.floor(x / scale) - quiet;
      const dark = row >= 0 && column >= 0
        && row < matrix.length && column < matrix.length
        && matrix[row]![column]!;
      const value = dark ? 0 : 255;
      const offset = (y * side + x) * 4;
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return jsQR(rgba, side, side, { inversionAttempts: "dontInvert" });
}

test("encodes LAN companion URLs that jsQR can decode back to the exact input", () => {
  const payloads = [
    "a",
    "http://192.168.1.20:8080/rooms/ABC123",
    "http://lulu.local:8080/room/123e4567-e89b-12d3-a456-426614174000?token=abcdef",
    `http://${"a".repeat(127)}`,
  ];
  for (const payload of payloads) {
    const matrix = encodeQrMatrix(payload);
    const decoded = decodeMatrix(matrix);
    assert.equal(decoded?.data, payload, `decode failed for ${payload.length}-byte payload`);
  }
});

test("selects the smallest QR version that fits the UTF-8 payload", () => {
  assert.equal(encodeQrMatrix("a").length, 21);
  assert.equal(encodeQrMatrix("http://192.168.1.20:8080/rooms/ABC123").length, 29);
  assert.equal(encodeQrMatrix(`http://${"a".repeat(127)}`).length, 41);
});

test("rejects payloads above the 134-byte capacity with a locatable stage error", () => {
  assert.throws(
    () => encodeQrMatrix(`http://${"a".repeat(128)}`),
    (error: unknown) => error instanceof Error
      && error.message.includes("stage=qr.encode code=ERR_QR_PAYLOAD_TOO_LONG"),
  );
});
