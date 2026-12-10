import { createHash, createHmac, randomBytes } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

/** 128 bits of CSPRNG output, hex encoded. */
export function randomNonce(): string {
  return randomBytes(16).toString("hex");
}
