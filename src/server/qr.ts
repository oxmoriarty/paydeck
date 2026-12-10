import "server-only";
import QRCode from "qrcode";

/**
 * QR for an application URL. Callers pass only Paydeck links (username or invoice reference),
 * never a wallet address or a Solana Pay URI.
 */
export async function qrDataUrl(url: string): Promise<string> {
  if (!/^https?:\/\//.test(url)) throw new Error("qr_requires_app_url");
  return QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 320, color: { dark: "#0b0b0c", light: "#ffffff" } });
}

export function appUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return `${base}${path}`;
}
