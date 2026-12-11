import type {
  DetectedCameraFace,
  DeviceCameraFacesFrame,
  DeviceCameraFrame,
} from "../plugins/core/contracts.js";

type CameraFacing = "front" | "back";

interface CameraFrameMetadataSource {
  readonly width: number;
  readonly height: number;
  readonly capturedAtMs: number;
  readonly capturedMonotonicMs?: number;
  readonly facesMonotonicMs?: number;
  readonly hfovDeg?: number;
  readonly faces?: readonly DetectedCameraFace[];
}

function clampFaceMetric(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

export function normalizeDetectedFaces(
  raw: readonly DetectedCameraFace[] | undefined,
): readonly DetectedCameraFace[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: DetectedCameraFace[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const trackId = Number.isFinite(item.trackId) ? Math.max(0, Math.trunc(item.trackId)) : 0;
    out.push({
      trackId,
      offsetX: clampFaceMetric(item.offsetX, -1, 1),
      offsetY: clampFaceMetric(item.offsetY, -1, 1),
      width: clampFaceMetric(item.width, 0, 1),
      height: clampFaceMetric(item.height, 0, 1),
      confidence: clampFaceMetric(item.confidence, 0, 1),
    });
  }
  return out;
}

function frameMetadata(source: CameraFrameMetadataSource, facing: CameraFacing) {
  return {
    width: source.width,
    height: source.height,
    facing,
    capturedAtMs: source.capturedAtMs,
    ...(source.capturedMonotonicMs !== undefined && source.capturedMonotonicMs > 0
      ? { capturedMonotonicMs: source.capturedMonotonicMs }
      : {}),
    ...(source.facesMonotonicMs !== undefined && source.facesMonotonicMs > 0
      ? { facesMonotonicMs: source.facesMonotonicMs }
      : {}),
    ...(source.hfovDeg !== undefined && source.hfovDeg > 0 ? { hfovDeg: source.hfovDeg } : {}),
  };
}

export function toDeviceCameraFacesFrame(
  source: CameraFrameMetadataSource,
  facing: CameraFacing,
  faces?: readonly DetectedCameraFace[],
): DeviceCameraFacesFrame {
  return {
    ...frameMetadata(source, facing),
    faces: faces ?? normalizeDetectedFaces(source.faces),
  };
}

export function toDeviceCameraFrame(
  source: CameraFrameMetadataSource & { readonly jpeg: Uint8Array },
  facing: CameraFacing,
  jpeg: Uint8Array = source.jpeg,
  faces?: readonly DetectedCameraFace[],
): DeviceCameraFrame {
  return {
    jpeg: new Uint8Array(jpeg),
    ...frameMetadata(source, facing),
    faces: faces ?? normalizeDetectedFaces(source.faces),
  };
}
