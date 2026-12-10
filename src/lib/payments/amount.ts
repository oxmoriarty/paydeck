/** Converts a user typed decimal string to integer base units. Returns null for anything ambiguous. */
export function toBaseUnits(input: string, decimals: number): bigint | null {
  const m = /^(\d{1,30})(?:\.(\d{1,30}))?$/.exec(input.trim());
  if (!m) return null;
  const frac = m[2] ?? "";
  if (frac.length > decimals) return null;
  const value = BigInt(m[1] + frac.padEnd(decimals, "0"));
  return value > 0n ? value : null;
}

/** Formats base units for display without floating point. */
export function fromBaseUnitsString(units: string, decimals: number, maxPlaces = 6): string {
  const s = units.padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).slice(0, maxPlaces).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
