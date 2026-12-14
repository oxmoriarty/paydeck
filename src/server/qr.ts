import "server-only";
import QRCode from "qrcode";
import { parseQrPayload } from "@/lib/qr/parse";
import { isValidSolanaAddress } from "@/lib/solana/siws";

/**
 * QR for an application URL. Callers pass only Paydeck links (an invoice link or a username link),
 * never a wallet address, an amount or a Solana Pay URI. The same parser the scanner uses must accept
 * the link, so a code this app generates is always one the scanner accepts. There is no payment
 * request QR.
 */
export async function qrDataUrl(url: string, opts: { errorCorrectionLevel?: "M" | "H" } = {}): Promise<string> {
  if (!/^https?:\/\//.test(url)) throw new Error("qr_requires_app_url");
  const parsed = parseQrPayload(url, { allowedOrigins: [new URL(url).origin] });
  if (!parsed.ok) throw new Error("qr_requires_paydeck_destination");
  return QRCode.toDataURL(url, { errorCorrectionLevel: opts.errorCorrectionLevel ?? "M", margin: 2, width: 320, color: { dark: "#0b0b0c", light: "#ffffff" } });
}

export function appUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return `${base}${path}`;
}

/**
 * QR holding only a Solana wallet address, for the Deposit screen of an embedded wallet. This is the one place a
 * wallet address is encoded: it is the account owner's own address, shown to the owner, so someone can send funds in.
 */
export async function addressQrDataUrl(address: string): Promise<string> {
  if (!isValidSolanaAddress(address)) throw new Error("qr_requires_solana_address");
  return QRCode.toDataURL(address, { errorCorrectionLevel: "M", margin: 2, width: 320, color: { dark: "#0b0b0c", light: "#ffffff" } });
}
