"use client";

import { Camera, SwitchCamera, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Notice } from "@/components/ui";
import { destinationHref, parseQrPayload, rejectMessage } from "@/lib/qr/parse";
import { ScannerController, type ScannerErrorCode, type ScannerState } from "@/lib/qr/scanner-controller";
import { openVideoSource } from "./frame-source";

const ERROR_TEXT: Record<ScannerErrorCode, string> = {
  insecure_context: "Camera scanning needs a secure (HTTPS) connection. Paste the link below instead.",
  unsupported: "This browser cannot open the camera for scanning. Paste the link below instead.",
  permission_denied: "Camera access was blocked. Allow the camera for this site in your browser settings, or paste the link below.",
  no_camera: "No camera was found on this device. Paste the link below instead.",
  camera_in_use: "The camera is busy or could not be started. Close other apps using it and try again, or paste the link below.",
  overconstrained: "The selected camera is not available. Try another camera or paste the link below.",
  already_active: "A scanner is already open. Close it first.",
  unknown: "The camera could not be started. Paste the link below instead.",
};

/**
 * Opens a camera QR scanner on demand. The camera is requested only after the person presses Scan,
 * and every track is stopped when the panel closes, a code is accepted, or the page unmounts.
 * A scanned or typed payload is parsed locally into a reference only, then the person is sent to the
 * normal Paydeck page, which loads everything authoritative from the backend.
 */
export function QrScanner({ authenticated }: { authenticated: boolean }) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<ScannerController | null>(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ScannerState | null>(null);
  const [message, setMessage] = useState("");
  const [manual, setManual] = useState("");
  const routeRef = useRef<(value: string, manual: boolean) => boolean>(() => false);

  function handle(value: string, fromManual: boolean): boolean {
    const origins = [window.location.origin, process.env.NEXT_PUBLIC_APP_URL ?? ""].filter(Boolean);
    const parsed = parseQrPayload(value, { allowedOrigins: origins, allowBare: fromManual, allowSolana: true });
    if (!parsed.ok) {
      setMessage(parsed.message ?? rejectMessage(parsed.reason));
      return false;
    }
    controllerRef.current?.complete();
    setOpen(false);
    router.push(destinationHref(parsed.destination, authenticated));
    return true;
  }
  useEffect(() => {
    routeRef.current = handle;
  });

  useEffect(() => {
    if (!open) return;
    const controller = new ScannerController({
      mediaDevices: typeof navigator !== "undefined" && navigator.mediaDevices ? (navigator.mediaDevices as never) : null,
      secureContext: window.isSecureContext,
      openSource: (stream) => openVideoSource(videoRef.current!, stream),
      onResult: (value) => void routeRef.current(value, false),
      now: () => Date.now(),
      schedule: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
    });
    controllerRef.current = controller;
    const unsubscribe = controller.subscribe(() => setState(controller.getState()));
    void controller.start();
    return () => {
      unsubscribe();
      controller.destroy();
      controllerRef.current = null;
    };
  }, [open]);

  if (!open) {
    return (
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setMessage("");
          setState(null);
          setOpen(true);
        }}
      >
        <Camera className="size-4" aria-hidden /> Scan QR code
      </Button>
    );
  }

  const scanning = state?.status === "scanning";
  return (
    <section aria-label="QR scanner" className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Scan a QR code</h2>
        <button type="button" aria-label="Close scanner" className="inline-flex min-h-11 min-w-11 items-center justify-center" onClick={() => setOpen(false)}>
          <X className="size-5" aria-hidden />
        </button>
      </div>
      <video ref={videoRef} className={scanning ? "aspect-square w-full rounded-lg bg-black object-cover" : "sr-only"} aria-label="Camera preview" muted playsInline />
      {(!state || state.status === "starting") && <p className="text-sm text-muted">Starting the camera. Allow access when your browser asks.</p>}
      {state?.error && <Notice tone="error">{ERROR_TEXT[state.error]}</Notice>}
      {scanning && state.devices.length > 1 && (
        <Button type="button" variant="secondary" onClick={() => void controllerRef.current?.switchCamera()}>
          <SwitchCamera className="size-4" aria-hidden /> Switch camera
        </Button>
      )}
      {message && <Notice tone="error">{message}</Notice>}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          handle(manual, true);
        }}
      >
        <Field
          id="qr-manual"
          label="Or paste an invoice link, invoice reference, username, wallet address or Solana Pay link"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <Button type="submit" variant="secondary" disabled={!manual.trim()}>
          Continue
        </Button>
      </form>
    </section>
  );
}
