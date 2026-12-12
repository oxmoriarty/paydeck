import { describe, expect, it } from "vitest";
import {
  createScannerLock,
  mapCameraError,
  ScannerController,
  type FrameSource,
  type MediaDevicesLike,
  type ScannerDeps,
  type StreamLike,
} from "@/lib/qr/scanner-controller";

class FakeTrack {
  stopped = 0;
  constructor(public deviceId = "cam-a") {}
  stop() {
    this.stopped++;
  }
  getSettings() {
    return { deviceId: this.deviceId };
  }
}

function setup(overrides: Partial<ScannerDeps> = {}) {
  const tracks: FakeTrack[] = [];
  const calls: unknown[] = [];
  const results: string[] = [];
  const frames: Array<string | null> = [];
  const sources: { closed: number }[] = [];
  let time = 0;
  const timers: Array<() => void> = [];
  let getUserMedia: MediaDevicesLike["getUserMedia"] = async (c) => {
    calls.push(c);
    const deviceId = (c.video as { deviceId?: { exact: string } })?.deviceId?.exact ?? "cam-a";
    const t = new FakeTrack(deviceId);
    tracks.push(t);
    return { getTracks: () => [t] } as StreamLike;
  };
  const md: MediaDevicesLike = {
    getUserMedia: (c) => getUserMedia(c),
    enumerateDevices: async () => [
      { kind: "videoinput", deviceId: "cam-a", label: "Back" },
      { kind: "videoinput", deviceId: "cam-b", label: "" },
      { kind: "audioinput", deviceId: "mic", label: "Mic" },
    ],
  };
  const deps: ScannerDeps = {
    mediaDevices: md,
    secureContext: true,
    openSource: async () => {
      const s = { closed: 0 };
      sources.push(s);
      const source: FrameSource = { read: async () => frames.shift() ?? null, close: () => void s.closed++ };
      return source;
    },
    onResult: (v) => results.push(v),
    now: () => time,
    schedule: (fn) => {
      timers.push(fn);
      return () => {
        const i = timers.indexOf(fn);
        if (i >= 0) timers.splice(i, 1);
      };
    },
    lock: createScannerLock(),
    ...overrides,
  };
  const controller = new ScannerController(deps);
  const tick = async () => {
    const fn = timers.shift();
    fn?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { controller, deps, tracks, calls, results, frames, sources, tick, timers, setGum: (f: MediaDevicesLike["getUserMedia"]) => (getUserMedia = f), advance: (ms: number) => (time += ms) };
}

const err = (name: string) => Object.assign(new Error(name), { name });

describe("permission", () => {
  it("is not requested by construction, only by start", async () => {
    const s = setup();
    expect(s.calls).toHaveLength(0);
    expect(s.controller.getState().status).toBe("idle");
    await s.controller.start();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toEqual({ video: { facingMode: { ideal: "environment" } }, audio: false });
    expect(s.controller.getState()).toMatchObject({ status: "scanning", activeDeviceId: "cam-a" });
  });
  it("lists only video inputs and labels unnamed cameras", async () => {
    const s = setup();
    await s.controller.start();
    expect(s.controller.getState().devices).toEqual([
      { deviceId: "cam-a", label: "Back" },
      { deviceId: "cam-b", label: "Camera 2" },
    ]);
  });
});

describe("error mapping", () => {
  const cases: Array<[string, string]> = [
    ["NotAllowedError", "permission_denied"],
    ["SecurityError", "permission_denied"],
    ["NotFoundError", "no_camera"],
    ["NotReadableError", "camera_in_use"],
    ["AbortError", "camera_in_use"],
    ["OverconstrainedError", "overconstrained"],
    ["SomethingElse", "unknown"],
  ];
  it.each(cases)("%s -> %s with manual fallback and a released lock", async (name, code) => {
    const s = setup();
    s.setGum(async () => {
      throw err(name);
    });
    await s.controller.start();
    expect(s.controller.getState()).toMatchObject({ status: "error", error: code, manualFallback: true });
    expect(s.deps.lock!.held).toBe(false);
  });
  it("retries once without the rear preference when it is overconstrained", async () => {
    const s = setup();
    let n = 0;
    s.setGum(async (c) => {
      s.calls.push(c);
      if (n++ === 0) throw err("OverconstrainedError");
      const t = new FakeTrack();
      s.tracks.push(t);
      return { getTracks: () => [t] };
    });
    await s.controller.start();
    expect(s.calls).toEqual([{ video: { facingMode: { ideal: "environment" } }, audio: false }, { video: true, audio: false }]);
    expect(s.controller.getState().status).toBe("scanning");
  });
  it("reports an insecure context without asking for the camera", async () => {
    const s = setup({ secureContext: false });
    await s.controller.start();
    expect(s.controller.getState()).toMatchObject({ status: "error", error: "insecure_context", manualFallback: true });
    expect(s.calls).toHaveLength(0);
  });
  it("reports missing media devices", async () => {
    const s = setup({ mediaDevices: null });
    await s.controller.start();
    expect(s.controller.getState()).toMatchObject({ error: "unsupported", manualFallback: true });
  });
  it("stops the stream when the frame source fails to open", async () => {
    const s = setup({
      openSource: async () => {
        throw err("NotReadableError");
      },
    });
    await s.controller.start();
    expect(s.controller.getState().error).toBe("camera_in_use");
    expect(s.tracks[0].stopped).toBe(1);
    expect(s.deps.lock!.held).toBe(false);
  });
  it("maps non error values to unknown", () => {
    expect(mapCameraError(null)).toBe("unknown");
    expect(mapCameraError("x")).toBe("unknown");
  });
});

describe("track lifecycle", () => {
  it("stops every track on stop, destroy and complete", async () => {
    for (const exit of ["stop", "destroy", "complete"] as const) {
      const s = setup();
      await s.controller.start();
      s.controller[exit]();
      expect(s.tracks.every((t) => t.stopped === 1)).toBe(true);
      expect(s.sources[0].closed).toBe(1);
      expect(s.deps.lock!.held).toBe(false);
    }
  });
  it("is idempotent", async () => {
    const s = setup();
    await s.controller.start();
    s.controller.stop();
    s.controller.stop();
    s.controller.destroy();
    expect(s.tracks[0].stopped).toBe(1);
  });
  it("discards a stream that arrives after stop", async () => {
    const s = setup();
    let resolve!: (st: StreamLike) => void;
    const late = new FakeTrack();
    s.setGum(() => new Promise<StreamLike>((r) => (resolve = r)));
    const started = s.controller.start();
    s.controller.stop();
    resolve({ getTracks: () => [late] });
    await started;
    expect(late.stopped).toBe(1);
    expect(s.controller.getState().status).toBe("stopped");
    expect(s.deps.lock!.held).toBe(false);
  });
  it("discards a stream that arrives after destroy (unmount during the permission prompt)", async () => {
    const s = setup();
    let resolve!: (st: StreamLike) => void;
    const late = new FakeTrack();
    s.setGum(() => new Promise<StreamLike>((r) => (resolve = r)));
    const started = s.controller.start();
    s.controller.destroy();
    resolve({ getTracks: () => [late] });
    await started;
    expect(late.stopped).toBe(1);
  });
  it("can start again after stop and releases the previous stream first", async () => {
    const s = setup();
    await s.controller.start();
    s.controller.stop();
    await s.controller.start();
    expect(s.tracks).toHaveLength(2);
    expect(s.tracks[0].stopped).toBe(1);
    expect(s.tracks[1].stopped).toBe(0);
  });
});

describe("single instance", () => {
  it("ignores a second start on the same controller", async () => {
    const s = setup();
    await Promise.all([s.controller.start(), s.controller.start()]);
    expect(s.calls).toHaveLength(1);
  });
  it("refuses a second controller while the first holds the camera, and lets it in after", async () => {
    const lock = createScannerLock();
    const a = setup({ lock });
    const b = setup({ lock });
    await a.controller.start();
    await b.controller.start();
    expect(b.controller.getState()).toMatchObject({ status: "error", error: "already_active", manualFallback: true });
    expect(b.calls).toHaveLength(0);
    b.controller.stop();
    expect(lock.held).toBe(true);
    a.controller.stop();
    expect(lock.held).toBe(false);
    await b.controller.start();
    expect(b.controller.getState().status).toBe("scanning");
  });
});

describe("scanning and duplicates", () => {
  it("delivers a value once while it stays in front of the camera", async () => {
    const s = setup();
    await s.controller.start();
    s.frames.push("A", "A", "A");
    for (let i = 0; i < 3; i++) await s.tick();
    expect(s.results).toEqual(["A"]);
  });
  it("delivers the same value again after the cooldown and a different value immediately", async () => {
    const s = setup();
    await s.controller.start();
    s.frames.push("A", "B", "B", "A");
    await s.tick();
    await s.tick();
    await s.tick();
    expect(s.results).toEqual(["A", "B"]);
    s.advance(3001);
    await s.tick();
    expect(s.results).toEqual(["A", "B", "A"]);
  });
  it("keeps scanning after an empty frame or a decoder error", async () => {
    const s = setup({
      openSource: async () => {
        let n = 0;
        return {
          read: async () => {
            if (n++ === 0) throw new Error("bad frame");
            return "OK";
          },
          close() {},
        };
      },
    });
    await s.controller.start();
    await s.tick();
    await s.tick();
    expect(s.results).toEqual(["OK"]);
  });
  it("stops reading after stop", async () => {
    const s = setup();
    await s.controller.start();
    s.controller.stop();
    s.frames.push("A");
    await s.tick();
    expect(s.results).toEqual([]);
    expect(s.timers).toHaveLength(0);
  });
});

describe("camera switching", () => {
  it("stops the old stream, opens the next device and wraps around", async () => {
    const s = setup();
    await s.controller.start();
    await s.controller.switchCamera();
    expect(s.tracks[0].stopped).toBe(1);
    expect(s.calls[1]).toEqual({ video: { deviceId: { exact: "cam-b" } }, audio: false });
    expect(s.controller.getState()).toMatchObject({ status: "scanning", activeDeviceId: "cam-b" });
    await s.controller.switchCamera();
    expect(s.tracks[1].stopped).toBe(1);
    expect(s.controller.getState().activeDeviceId).toBe("cam-a");
    s.controller.stop();
    expect(s.tracks.every((t) => t.stopped === 1)).toBe(true);
  });
  it("is a no-op with one camera or when not scanning", async () => {
    const s = setup();
    await s.controller.switchCamera();
    expect(s.calls).toHaveLength(0);
  });
  it("reports a failed switch, releases the lock and offers manual entry", async () => {
    const s = setup();
    await s.controller.start();
    s.setGum(async () => {
      throw err("NotReadableError");
    });
    await s.controller.switchCamera();
    expect(s.controller.getState()).toMatchObject({ status: "error", error: "camera_in_use", manualFallback: true });
    expect(s.tracks[0].stopped).toBe(1);
    expect(s.deps.lock!.held).toBe(false);
  });
});

describe("state notifications", () => {
  it("notifies subscribers and stops after unsubscribe", async () => {
    const s = setup();
    const seen: string[] = [];
    const off = s.controller.subscribe(() => seen.push(s.controller.getState().status));
    await s.controller.start();
    off();
    s.controller.stop();
    expect(seen).toEqual(["starting", "scanning"]);
  });
});
