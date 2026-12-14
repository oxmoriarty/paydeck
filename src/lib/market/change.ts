/**
 * CoinGecko's 24 hour price change arrives as signed decimal text in percent, for example "-1.8867250098940773".
 * Returns it rounded to 2 places, or null when it is missing or not a plain finite number (never guessed).
 */
export function parseChangePct(input: string | null | undefined): number | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
}
