import type { FrameSource, StreamLike } from "@/lib/qr/scanner-controller";

type NativeDetector = { detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>> };
type NativeDetectorCtor = { new (opts: { formats: string[] }): NativeDetector; getSupportedFormats?: () => Promise<string[]> };

/**
 * Native BarcodeDetector is a progressive path only (MDN lists it as limited availability and not
 * Baseline). It is used when getSupportedFormats() reports qr_code. Otherwise jsQR decodes canvas frames.
 */
async function nativeDetector(): Promise<NativeDetector | null> {
  const Ctor = (globalThis as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const formats = (await Ctor.getSupportedFormats?.()) ?? [];
    return formats.includes("qr_code") ? new Ctor({ formats: ["qr_code"] }) : null;
  } catch {
    return null;
  }
}

/** Attaches the stream to a video element and decodes frames from it. Browser only. */
export async function openVideoSource(video: HTMLVideoElement, stream: StreamLike): Promise<FrameSource> {
  video.muted = true;
  video.setAttribute("playsinline", "true");
  video.srcObject = stream as MediaStream;
  await video.play();
  const native = await nativeDetector();
  const jsQR = native ? null : (await import("jsqr")).default;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  return {
    async read() {
      if (video.readyState < 2 || !video.videoWidth) return null;
      if (native) {
        const found = await native.detect(video);
        return found[0]?.rawValue ?? null;
      }
      if (!ctx || !jsQR) return null;
      // Downscale large frames: decoding cost grows with pixels and QR codes survive 640 px.
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" })?.data ?? null;
    },
    close() {
      video.pause();
      video.srcObject = null;
    },
  };
}
