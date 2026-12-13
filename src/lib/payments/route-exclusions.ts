/**
 * Short lived, per payer note that a JupiterZ (RFQ) route was refused because the wallet added checks to the transaction
 * (D-45). While it holds, the next order for that payer asks Jupiter to exclude the jupiterz router. This only removes
 * one router for that payer for a few minutes. It changes no fee, slippage, receiver or validation rule.
 *
 * The note lives in the memory of the server instance, so it is best effort: a retry on another instance can be routed to
 * JupiterZ again and is refused again with the same message. It is never a safety control.
 */
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 1000;
const noted = new Map<string, number>();

export function noteJupiterzRefused(payerWallet: string, now: number = Date.now()): void {
  if (noted.size >= MAX_ENTRIES) for (const [k, t] of noted) if (t <= now) noted.delete(k);
  if (noted.size >= MAX_ENTRIES) noted.clear();
  noted.set(payerWallet, now + TTL_MS);
}

export function shouldExcludeJupiterz(payerWallet: string, now: number = Date.now()): boolean {
  const until = noted.get(payerWallet);
  if (until === undefined) return false;
  if (until <= now) {
    noted.delete(payerWallet);
    return false;
  }
  return true;
}

export function clearJupiterzNotes(): void {
  noted.clear();
}
