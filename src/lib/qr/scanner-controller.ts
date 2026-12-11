/**
 * Framework free camera scanner controller. It owns the camera lifecycle and nothing else: it never
 * touches the DOM, React or a concrete decoder. Everything environmental is injected (media devices,
 * the frame source that decodes video frames, the clock, the timer), so the lifecycle is tested with
 * fakes. See src/features/scanner for the browser glue.
 *
 * Guarantees:
 * - No camera permission is requested on construction or import, only inside start().
 * - Every MediaStreamTrack is stopped on stop(), destroy(), complete(), on a failed start, on a
 *   camera switch, and when a stream arrives after the scanner was already stopped.
 * - One active scanner at a time (shared lock). A second start() reports "already_active".
 * - The same decoded value inside the cooldown, or equal to the last accepted value, is delivered once.
 * - Every failure sets a distinct error code and enables the manual entry fallback.
 */

export type ScannerErrorCode =
  | "insecure_context"
  | "unsupported"
  | "permission_denied"
  | "no_camera"
  | "camera_in_use"
  | "overconstrained"
  | "already_active"
  | "unknown";

export type ScannerStatus = "idle" | "starting" | "scanning" | "stopped" | "completed" | "error";

export type CameraDevice = { deviceId: string; label: string };

export type ScannerState = {
  status: ScannerStatus;
  error: ScannerErrorCode | null;
  devices: CameraDevice[];
  activeDeviceId: string | null;
  /** True whenever camera scanning is not running. The UI always offers manual entry too. */
  manualFallback: boolean;
};

export type TrackLike = { stop(): void; getSettings?(): { deviceId?: string } };
export type StreamLike = { getTracks(): TrackLike[] };

export type MediaDevicesLike = {
  getUserMedia(constraints: { video: boolean | Record<string, unknown>; audio: false }): Promise<StreamLike>;
  enumerateDevices(): Promise<Array<{ kind: string; deviceId: string; label: string }>>;
};

/** Reads frames from one open stream. close() releases element and decoder resources, not the tracks. */
export type FrameSource = { read(): Promise<string | null>; close(): void };

export type ScannerLock = { held: boolean };
export function createScannerLock(): ScannerLock {
  return { held: false };
}
/** Shared by every controller in the page so two scanners can never hold the camera. */
const pageLock = createScannerLock();

export type ScannerDeps = {
  mediaDevices: MediaDevicesLike | null;
  secureContext: boolean;
  openSource(stream: StreamLike): Promise<FrameSource>;
  onResult(value: string): void;
  now(): number;
  /** Runs fn after ms and returns a cancel function. */
  schedule(fn: () => void, ms: number): () => void;
  lock?: ScannerLock;
  cooldownMs?: number;
  intervalMs?: number;
};

export function mapCameraError(err: unknown): ScannerErrorCode {
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
    case "PermissionDeniedError":
      return "permission_denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "no_camera";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "camera_in_use";
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "overconstrained";
    default:
      return "unknown";
  }
}

const REAR_PREFERENCE = { video: { facingMode: { ideal: "environment" } }, audio: false } as const;

export class ScannerController {
  private state: ScannerState = { status: "idle", error: null, devices: [], activeDeviceId: null, manualFallback: false };
  private listeners = new Set<() => void>();
  private stream: StreamLike | null = null;
  private source: FrameSource | null = null;
  private cancelTick: (() => void) | null = null;
  private holdsLock = false;
  /** Bumped on every start, switch and stop so a late async result from an older attempt is discarded. */
  private generation = 0;
  private reading = false;
  private lastValue: string | null = null;
  private lastAt = 0;
  private readonly lock: ScannerLock;
  private readonly cooldownMs: number;
  private readonly intervalMs: number;

  constructor(private readonly deps: ScannerDeps) {
    this.lock = deps.lock ?? pageLock;
    this.cooldownMs = deps.cooldownMs ?? 3000;
    this.intervalMs = deps.intervalMs ?? 250;
  }

  getState(): ScannerState {
    return this.state;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<ScannerState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of [...this.listeners]) fn();
  }

  /** Asks for the camera. The only place permission is requested. */
  async start(): Promise<void> {
    if (this.state.status === "starting" || this.state.status === "scanning") return;
    if (!this.deps.secureContext) return this.fail("insecure_context");
    const md = this.deps.mediaDevices;
    if (!md || typeof md.getUserMedia !== "function") return this.fail("unsupported");
    if (this.lock.held) return this.fail("already_active");
    this.lock.held = true;
    this.holdsLock = true;
    this.lastValue = null;
    const gen = ++this.generation;
    this.set({ status: "starting", error: null, manualFallback: false });
    try {
      let stream: StreamLike;
      try {
        stream = await md.getUserMedia(REAR_PREFERENCE);
      } catch (err) {
        // A device with no rear camera constraint support: retry once without a preference.
        if (mapCameraError(err) !== "overconstrained") throw err;
        stream = await md.getUserMedia({ video: true, audio: false });
      }
      await this.attach(stream, gen);
    } catch (err) {
      if (gen !== this.generation) return;
      this.release();
      this.fail(mapCameraError(err));
    }
  }

  private async attach(stream: StreamLike, gen: number): Promise<void> {
    if (gen !== this.generation) {
      // Stopped while the browser was showing the permission prompt: do not keep the camera.
      stopStream(stream);
      return;
    }
    this.stream = stream;
    let source: FrameSource;
    try {
      source = await this.deps.openSource(stream);
    } catch (err) {
      if (gen === this.generation) {
        this.release();
        this.fail(mapCameraError(err));
      } else stopStream(stream);
      return;
    }
    if (gen !== this.generation) {
      source.close();
      stopStream(stream);
      return;
    }
    this.source = source;
    const devices = await this.listDevices();
    if (gen !== this.generation) return;
    const active = stream.getTracks()[0]?.getSettings?.().deviceId ?? null;
    this.set({ status: "scanning", error: null, devices, activeDeviceId: active, manualFallback: false });
    this.scheduleTick(gen);
  }

  private async listDevices(): Promise<CameraDevice[]> {
    try {
      const all = (await this.deps.mediaDevices?.enumerateDevices()) ?? [];
      return all.filter((d) => d.kind === "videoinput" && d.deviceId).map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
    } catch {
      return [];
    }
  }

  private scheduleTick(gen: number) {
    this.cancelTick?.();
    this.cancelTick = this.deps.schedule(() => void this.tick(gen), this.intervalMs);
  }

  private async tick(gen: number) {
    if (gen !== this.generation || this.state.status !== "scanning" || !this.source) return;
    if (!this.reading) {
      this.reading = true;
      try {
        const value = await this.source.read();
        if (gen === this.generation && value) this.accept(value);
      } catch {
        // A single bad frame is not fatal.
      } finally {
        this.reading = false;
      }
    }
    if (gen === this.generation && this.state.status === "scanning") this.scheduleTick(gen);
  }

  private accept(value: string) {
    const at = this.deps.now();
    // The same code held in front of the camera is read many times a second. Deliver it once per cooldown.
    if (value === this.lastValue && at - this.lastAt < this.cooldownMs) return;
    this.lastValue = value;
    this.lastAt = at;
    this.deps.onResult(value);
  }

  /** Switches to the next camera. Stops the current stream first so devices that allow one stream can open. */
  async switchCamera(): Promise<void> {
    const { devices, activeDeviceId, status } = this.state;
    if (status !== "scanning" || devices.length < 2) return;
    const index = devices.findIndex((d) => d.deviceId === activeDeviceId);
    const next = devices[(index + 1) % devices.length];
    const md = this.deps.mediaDevices;
    if (!md) return;
    const gen = ++this.generation;
    this.cancelTick?.();
    this.cancelTick = null;
    this.closeSource();
    this.set({ status: "starting", error: null });
    try {
      const stream = await md.getUserMedia({ video: { deviceId: { exact: next.deviceId } }, audio: false });
      await this.attach(stream, gen);
    } catch (err) {
      if (gen !== this.generation) return;
      this.release();
      this.fail(mapCameraError(err));
    }
  }

  /** Stops the camera and releases the instance lock. Safe to call more than once. */
  stop(): void {
    if (this.state.status === "idle" || this.state.status === "stopped" || this.state.status === "completed") {
      this.release();
      return;
    }
    this.generation++;
    this.release();
    this.set({ status: "stopped", error: null, activeDeviceId: null, manualFallback: true });
  }

  /** The caller accepted a result. Stops the camera for good until start() is called again. */
  complete(): void {
    this.generation++;
    this.release();
    this.set({ status: "completed", error: null, activeDeviceId: null, manualFallback: false });
  }

  /** Unmount. Stops everything and drops listeners. */
  destroy(): void {
    this.generation++;
    this.release();
    this.listeners.clear();
    this.state = { ...this.state, status: "stopped", activeDeviceId: null };
  }

  private fail(error: ScannerErrorCode) {
    this.set({ status: "error", error, activeDeviceId: null, manualFallback: true });
  }

  private closeSource() {
    try {
      this.source?.close();
    } catch {
      // Closing a decoder must not stop the tracks from being released.
    }
    this.source = null;
    if (this.stream) stopStream(this.stream);
    this.stream = null;
  }

  private release() {
    this.cancelTick?.();
    this.cancelTick = null;
    this.closeSource();
    this.reading = false;
    if (this.holdsLock) {
      this.lock.held = false;
      this.holdsLock = false;
    }
  }
}

function stopStream(stream: StreamLike) {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Keep stopping the remaining tracks.
    }
  }
}
