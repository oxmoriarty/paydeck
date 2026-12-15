import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** Inter (SIL Open Font License, see src/assets/fonts/OFL.txt). It has the naira, euro and dollar signs. Read from disk once. */
const FILES = [
  { name: "Inter", file: "Inter_400Regular.ttf", weight: 400 as const },
  { name: "Inter", file: "Inter_700Bold.ttf", weight: 700 as const },
];

export const FONT_DIR = path.join(process.cwd(), "src", "assets", "fonts");

let cache: Promise<{ name: string; data: ArrayBuffer; weight: 400 | 700; style: "normal" }[]> | undefined;

export function receiptFonts() {
  cache ??= Promise.all(
    FILES.map(async (f) => {
      const buf = await readFile(path.join(FONT_DIR, f.file));
      return { name: f.name, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, weight: f.weight, style: "normal" as const };
    }),
  );
  return cache;
}
