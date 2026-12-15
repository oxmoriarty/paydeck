/**
 * Reads the character map of a TrueType font (formats 4 and 12) to tell whether it has a real glyph for a code point.
 * Used to prove the bundled receipt font draws the naira, euro and dollar signs instead of a blank box.
 */
export function fontHasGlyph(font: Uint8Array, codePoint: number): boolean {
  const v = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tables = v.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(font[rec], font[rec + 1], font[rec + 2], font[rec + 3]);
    if (tag === "cmap") cmap = v.getUint32(rec + 8);
  }
  if (cmap < 0) return false;
  const subtables = v.getUint16(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const base = cmap + v.getUint32(cmap + 4 + i * 8 + 4);
    const format = v.getUint16(base);
    if (format === 4) {
      const segs = v.getUint16(base + 6) / 2;
      const ends = base + 14;
      const starts = ends + segs * 2 + 2;
      const deltas = starts + segs * 2;
      const ranges = deltas + segs * 2;
      for (let s = 0; s < segs; s++) {
        if (codePoint > v.getUint16(ends + s * 2)) continue;
        if (codePoint < v.getUint16(starts + s * 2)) break;
        const offset = v.getUint16(ranges + s * 2);
        if (offset === 0) return ((codePoint + v.getInt16(deltas + s * 2)) & 0xffff) !== 0;
        const glyph = v.getUint16(ranges + s * 2 + offset + (codePoint - v.getUint16(starts + s * 2)) * 2);
        return glyph !== 0;
      }
    } else if (format === 12) {
      const groups = v.getUint32(base + 12);
      for (let g = 0; g < groups; g++) {
        const at = base + 16 + g * 12;
        if (codePoint >= v.getUint32(at) && codePoint <= v.getUint32(at + 4)) return v.getUint32(at + 8) + (codePoint - v.getUint32(at)) !== 0;
      }
    }
  }
  return false;
}
