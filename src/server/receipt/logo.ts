import "server-only";
import { safeTokenImageUrl } from "@/lib/market/token-image";

const TIMEOUT_MS = 2000;
const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const HIT_TTL_MS = 6 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 200;

const cache = new Map<string, { dataUrl: string | null; expires: number }>();

/** Raster formats ImageResponse draws. WebP and SVG are not accepted, so the file keeps its letter badge for them. */
function rasterType(b: Uint8Array): "image/png" | "image/jpeg" | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

async function readCapped(res: Response): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES || !res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function download(start: string): Promise<string | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = safeTokenImageUrl(start);
  for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { redirect: "manual", signal, headers: { Accept: "image/png,image/jpeg" }, cache: "no-store" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel();
      // Every hop must be https on an allowed host again. Anything else ends the attempt.
      url = location ? safeTokenImageUrl(new URL(location, url).toString()) : null;
      continue;
    }
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "image/png" && type !== "image/jpeg") return null;
    const bytes = await readCapped(res);
    if (!bytes || rasterType(bytes) !== type) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  return null;
}

/**
 * The token logo as a data URL for the receipt files, or null when anything is off (host not allowed, redirect to
 * another host, timeout, too large, not PNG or JPEG, network error). Null means the file draws the letter badge.
 * Results are cached in process: 6 hours for a logo, 1 minute for a miss.
 */
export async function receiptLogoDataUrl(url: string | null): Promise<string | null> {
  const safe = safeTokenImageUrl(url);
  if (!safe) return null;
  const hit = cache.get(safe);
  if (hit && hit.expires > Date.now()) return hit.dataUrl;
  let dataUrl: string | null = null;
  try {
    dataUrl = await download(safe);
  } catch {
    dataUrl = null;
  }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(safe, { dataUrl, expires: Date.now() + (dataUrl ? HIT_TTL_MS : MISS_TTL_MS) });
  return dataUrl;
}

/** Test helper. */
export function clearReceiptLogoCache(): void {
  cache.clear();
}
