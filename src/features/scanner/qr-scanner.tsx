"use client";

import { ScanLine, SwitchCamera, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
export function QrScanner({
  authenticated,
  sheet = false,
  renderTrigger,
}: {
  authenticated: boolean;
  /** Opens as a sheet over the page (a bottom sheet on phones, a centered card from 768px) instead of an inline panel. */
  sheet?: boolean;
  /** Replaces the default scan icon button. Call `open` to start scanning. */
  renderTrigger?: (open: () => void) => ReactNode;
}) {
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

  useEffect(() => {
    if (!open || !sheet) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, sheet]);

  const start = () => {
    setMessage("");
    setState(null);
    setOpen(true);
  };

  if (!open) {
    if (renderTrigger) return <>{renderTrigger(start)}</>;
    return (
      <button
        type="button"
        aria-label="Scan QR code"
        title="Scan QR code"
        onClick={start}
        className="inline-flex size-11 items-center justify-center rounded-full text-muted transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <ScanLine className="size-6" aria-hidden strokeWidth={1.75} />
      </button>
    );
  }

  const scanning = state?.status === "scanning";
  const panel = (
    <section aria-label="QR scanner" className={sheet ? "space-y-3" : "space-y-3 rounded-lg border border-border p-3"}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Scan a QR code</h2>
        <button type="button" autoFocus={sheet} aria-label="Close scanner" className="inline-flex min-h-11 min-w-11 items-center justify-center" onClick={() => setOpen(false)}>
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
  if (!sheet) return panel;
  return (
    <>
      {renderTrigger?.(start)}
    <div role="dialog" aria-modal="true" aria-label="Scan a QR code" className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center md:p-6">
      <div className="sheet-up max-h-dvh w-full max-w-md overflow-y-auto rounded-t-3xl border border-border bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:rounded-2xl">{panel}</div>
    </div>
    </>
  );
}
