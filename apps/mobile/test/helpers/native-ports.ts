import type {
  NativeDeviceCameraFacesFrame,
  NativeDeviceCameraFrame,
  NativeDeviceCameraPort,
  NativeDeviceMotionPort,
  NativeDeviceMotionSample,
  NativeLanHttpRequest,
  NativeLanRoomInfo,
  NativeLanRoomPort,
} from "../../shared/plugin-api/index.js";

export class LifecycleCameraPort implements NativeDeviceCameraPort {
  readonly activeSessions = new Set<string>();
  readonly foregroundCalls: boolean[] = [];
  stopAllCalls = 0;
  disposeCalls = 0;
  stopAllError: Error | undefined;

  constructor(
    private readonly log: string[],
    private readonly name: string,
  ) {}

  permission(): string {
    return "granted";
  }

  async requestPermission(): Promise<string> {
    return "granted";
  }

  async openSession(
    _facing: string,
    _maxDimension: number,
    _maxFps: number,
    sessionId: string,
  ): Promise<string> {
    this.log.push(`${this.name}.openSession:${sessionId}`);
    this.activeSessions.add(sessionId);
    return sessionId;
  }

  reconfigureSession(sessionId: string): void {
    if (!this.activeSessions.has(sessionId)) {
      throw new Error(`missing camera session ${sessionId}`);
    }
  }

  status(): string {
    return "{}";
  }

  async captureFrame(sessionId: string, _maxDimension: number, afterSeq: number): Promise<NativeDeviceCameraFrame> {
    if (!this.activeSessions.has(sessionId)) {
      throw new Error(`[stage=test.capture code=ERR_DEVICE_CAMERA_SESSION_MISSING] ${sessionId}`);
    }
    return {
      jpeg: new Uint8Array([0xff, 0xd9]),
      width: 320,
      height: 180,
      facing: "front",
      capturedAtMs: 1,
      seq: afterSeq + 1,
      faces: [],
    };
  }

  async captureFaces(): Promise<NativeDeviceCameraFacesFrame> {
    // Characterization only cares about lifecycle calls, so keep the pump parked.
    return new Promise<NativeDeviceCameraFacesFrame>(() => {});
  }

  closeSession(sessionId: string): void {
    this.log.push(`${this.name}.closeSession:${sessionId}`);
    this.activeSessions.delete(sessionId);
  }

  setForeground(active: boolean): void {
    this.log.push(`${this.name}.setForeground:${active}`);
    this.foregroundCalls.push(active);
  }

  stopAll(): void {
    this.log.push(`${this.name}.stopAll`);
    this.stopAllCalls += 1;
    if (this.stopAllError) throw this.stopAllError;
    this.activeSessions.clear();
  }

  dispose(): void {
    this.log.push(`${this.name}.dispose`);
    this.disposeCalls += 1;
  }
}

export class LifecycleMotionPort implements NativeDeviceMotionPort {
  readonly activeSessions = new Set<string>();
  stopAllCalls = 0;
  disposeCalls = 0;
  stopAllError: Error | undefined;

  constructor(
    private readonly log: string[],
    private readonly name: string,
  ) {}

  availability(): string {
    return "available";
  }

  async startSession(_rateHz: number, sessionId: string): Promise<string> {
    this.log.push(`${this.name}.startSession:${sessionId}`);
    this.activeSessions.add(sessionId);
    return sessionId;
  }

  status(sessionId: string): string {
    return this.activeSessions.has(sessionId) ? "streaming" : "stopped";
  }

  latestSample(): NativeDeviceMotionSample | null {
    return null;
  }

  async readNextSample(): Promise<NativeDeviceMotionSample> {
    // Characterization only cares about lifecycle calls, so keep the pump parked.
    return new Promise<NativeDeviceMotionSample>(() => {});
  }

  resetHeading(): NativeDeviceMotionSample | null {
    return null;
  }

  stopSession(sessionId: string): void {
    this.log.push(`${this.name}.stopSession:${sessionId}`);
    this.activeSessions.delete(sessionId);
  }

  setForeground(active: boolean): void {
    this.log.push(`${this.name}.setForeground:${active}`);
  }

  stopAll(): void {
    this.log.push(`${this.name}.stopAll`);
    this.stopAllCalls += 1;
    if (this.stopAllError) throw this.stopAllError;
    this.activeSessions.clear();
  }

  dispose(): void {
    this.log.push(`${this.name}.dispose`);
    this.disposeCalls += 1;
  }
}

export class LifecycleLanPort implements NativeLanRoomPort {
  readonly activeRooms = new Set<string>();
  stopAllCalls = 0;
  disposeCalls = 0;
  stopAllError: Error | undefined;

  constructor(
    private readonly log: string[],
    private readonly name: string,
  ) {}

  async openRoom(roomId: string, preferredPort?: number): Promise<NativeLanRoomInfo> {
    this.log.push(`${this.name}.openRoom:${roomId}`);
    this.activeRooms.add(roomId);
    const port = preferredPort && preferredPort > 0 ? preferredPort : 43120;
    return {
      roomId,
      port,
      lanIpv4: "192.168.31.88",
      baseUrl: `http://192.168.31.88:${port}`,
    };
  }

  async nextRequest(roomId: string): Promise<NativeLanHttpRequest> {
    if (!this.activeRooms.has(roomId)) {
      throw new Error(`[stage=test.next code=ERR_LAN_ROOM_CLOSED] ${roomId}`);
    }
    // Keep the request loop parked; lifecycle calls must not depend on HTTP traffic.
    return new Promise<NativeLanHttpRequest>(() => {});
  }

  respondRequest(): void {}

  notifyRevision(): void {}

  refreshAddresses(roomId: string): NativeLanRoomInfo {
    return {
      roomId,
      port: 43120,
      lanIpv4: "192.168.31.88",
      baseUrl: "http://192.168.31.88:43120",
    };
  }

  closeRoom(roomId: string): void {
    this.log.push(`${this.name}.closeRoom:${roomId}`);
    this.activeRooms.delete(roomId);
  }

  setForeground(active: boolean): void {
    this.log.push(`${this.name}.setForeground:${active}`);
  }

  stopAll(): void {
    this.log.push(`${this.name}.stopAll`);
    this.stopAllCalls += 1;
    if (this.stopAllError) throw this.stopAllError;
    this.activeRooms.clear();
  }

  dispose(): void {
    this.log.push(`${this.name}.dispose`);
    this.disposeCalls += 1;
  }
}

export class FakeNativeDeviceCamera implements NativeDeviceCameraPort {
  permissionState: "granted" | "denied" | "undetermined" | "unavailable" = "granted";
  requestPermissionResult: "granted" | "denied" | "unavailable" = "granted";
  foreground = true;

  readonly openCalls: Array<{
    facing: string;
    maxDimension: number;
    maxFps: number;
    requestedSessionId: string;
    returnedSessionId: string;
  }> = [];
  readonly reconfigureCalls: Array<{
    sessionId: string;
    maxDimension: number;
    maxFps: number;
  }> = [];
  readonly closeCalls: string[] = [];
  readonly activeSessions = new Map<
    string,
    { facing: string; maxDimension: number; maxFps: number; seq: number }
  >();

  permission(): string {
    return this.permissionState;
  }

  async requestPermission(): Promise<string> {
    this.permissionState = this.requestPermissionResult;
    return this.requestPermissionResult;
  }

  async openSession(
    facing: string,
    maxDimension: number,
    maxFps: number,
    sessionId: string,
  ): Promise<string> {
    const id = sessionId.trim() || `cam-${facing}-${this.openCalls.length + 1}`;
    this.openCalls.push({
      facing,
      maxDimension,
      maxFps,
      requestedSessionId: sessionId,
      returnedSessionId: id,
    });
    this.activeSessions.set(id, { facing, maxDimension, maxFps, seq: 0 });
    return id;
  }

  reconfigureSession(sessionId: string, maxDimension: number, maxFps: number): void {
    const entry = this.activeSessions.get(sessionId);
    if (!entry) {
      throw new Error(`[stage=native.reconfigure code=ERR_DEVICE_CAMERA_SESSION_MISSING] Missing ${sessionId}`);
    }
    entry.maxDimension = maxDimension;
    entry.maxFps = maxFps;
    this.reconfigureCalls.push({ sessionId, maxDimension, maxFps });
  }

  status(sessionId: string): string {
    const entry = this.activeSessions.get(sessionId);
    if (!entry) {
      throw new Error(`[stage=native.status code=ERR_DEVICE_CAMERA_SESSION_MISSING] Missing ${sessionId}`);
    }
    return JSON.stringify({
      sessionId,
      facing: entry.facing,
      frames: entry.seq,
      width: entry.maxDimension,
      height: Math.round((entry.maxDimension * 9) / 16),
      closed: false,
    });
  }

  async captureFrame(
    sessionId: string,
    maxDimension: number,
    afterSeq: number,
  ): Promise<NativeDeviceCameraFrame> {
    const entry = this.activeSessions.get(sessionId);
    if (!entry) {
      throw new Error(`[stage=native.capture code=ERR_DEVICE_CAMERA_SESSION_MISSING] Missing ${sessionId}`);
    }
    if (afterSeq >= entry.seq) {
      entry.seq = afterSeq + 1;
    }
    const width = Math.min(maxDimension, entry.maxDimension);
    const height = Math.round((width * 9) / 16);
    const jpeg = new Uint8Array([0xff, 0xd8, entry.seq & 0xff, width & 0xff, 0xff, 0xd9]);
    return {
      jpeg,
      width,
      height,
      facing: entry.facing,
      capturedAtMs: Date.now(),
      seq: entry.seq,
    };
  }

  closeSession(sessionId: string): void {
    if (this.activeSessions.delete(sessionId)) {
      this.closeCalls.push(sessionId);
    }
  }

  setForeground(active: boolean): void {
    this.foreground = active;
  }

  stopAll(): void {
    for (const id of [...this.activeSessions.keys()]) {
      this.closeSession(id);
    }
  }
}
