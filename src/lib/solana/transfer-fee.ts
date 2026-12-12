/**
 * Token-2022 transfer fee math (TransferFeeConfig extension). Pure functions, no network.
 *
 * Token-2022 charges, for a transfer of `amount`: `ceil(amount * bps / 10_000)`, capped at `maximumFee`,
 * and zero when the rate is zero. The older fee applies before the epoch of the newer fee and the newer
 * fee from that epoch on (inclusive). A transaction that lands right at an epoch change may be charged
 * either, so the schedule is resolved to the higher of the two when the change is at most one epoch away.
 */
export interface TransferFee {
  bps: number;
  maximumFee: bigint;
}

export interface FeeScheduleEntry extends TransferFee {
  epoch: bigint;
}

export interface TransferFeeSchedule {
  older: FeeScheduleEntry;
  newer: FeeScheduleEntry;
}

const U64_MAX = 0xffff_ffff_ffff_ffffn;

function parseEntry(raw: unknown): FeeScheduleEntry | null {
  const x = raw as { epoch?: unknown; transferFeeBasisPoints?: unknown; maximumFee?: unknown } | null | undefined;
  if (!x || typeof x !== "object") return null;
  const bps = x.transferFeeBasisPoints;
  if (typeof bps !== "number" || !Number.isInteger(bps) || bps < 0 || bps > 10_000) return null;
  const big = (v: unknown): bigint | null => ((typeof v === "number" && Number.isSafeInteger(v) && v >= 0) || (typeof v === "string" && /^\d{1,20}$/.test(v)) ? BigInt(v as number | string) : null);
  const epoch = big(x.epoch);
  const maximumFee = big(x.maximumFee);
  if (epoch === null || maximumFee === null || epoch > U64_MAX || maximumFee > U64_MAX) return null;
  return { epoch, bps, maximumFee };
}

/** Reads the `jsonParsed` transferFeeConfig state. Anything unexpected returns null (the caller must then treat the token as ineligible). */
export function parseTransferFeeSchedule(state: unknown): TransferFeeSchedule | null {
  const s = state as { olderTransferFee?: unknown; newerTransferFee?: unknown } | null | undefined;
  if (!s || typeof s !== "object") return null;
  const older = parseEntry(s.olderTransferFee);
  const newer = parseEntry(s.newerTransferFee);
  return older && newer ? { older, newer } : null;
}

/** Exact fee the token withholds when `amount` is transferred under `fee`. */
export function transferFeeOf(amount: bigint, fee: TransferFee): bigint {
  if (amount <= 0n || fee.bps === 0) return 0n;
  const raw = (amount * BigInt(fee.bps) + 9_999n) / 10_000n;
  return raw > fee.maximumFee ? fee.maximumFee : raw;
}

/**
 * The fee to plan with at `currentEpoch`. Before the newer fee's epoch the older fee applies, except that when the
 * change is at most one epoch away (the transaction may land after it) the higher rate and higher cap of both are used.
 */
export function effectiveTransferFee(schedule: TransferFeeSchedule, currentEpoch: bigint): TransferFee {
  const { older, newer } = schedule;
  if (currentEpoch >= newer.epoch) return { bps: newer.bps, maximumFee: newer.maximumFee };
  if (currentEpoch + 1n >= newer.epoch) {
    return { bps: Math.max(older.bps, newer.bps), maximumFee: older.maximumFee > newer.maximumFee ? older.maximumFee : newer.maximumFee };
  }
  return { bps: older.bps, maximumFee: older.maximumFee };
}

/**
 * Smallest amount to send so that after the token's fee `net` is left: the least `gross` with `gross - fee(gross) >= net`.
 * Returns null when no such amount can be represented (u64 overflow).
 */
export function grossAmountForNet(net: bigint, fee: TransferFee): bigint | null {
  if (net <= 0n) return null;
  if (fee.bps === 0) return net;
  // Upper bound: with the cap the fee never exceeds maximumFee. Without it gross * (1 - rate) >= net.
  let gross = fee.bps >= 10_000 ? net + fee.maximumFee : (net * 10_000n + BigInt(10_000 - fee.bps) - 1n) / BigInt(10_000 - fee.bps);
  if (gross > net + fee.maximumFee) gross = net + fee.maximumFee;
  // The estimate can be off by a few units because of the ceiling. Walk to the exact smallest value.
  for (let i = 0; i < 64 && gross - transferFeeOf(gross, fee) < net; i++) gross += 1n;
  for (let i = 0; i < 64 && gross > net && gross - 1n - transferFeeOf(gross - 1n, fee) >= net; i++) gross -= 1n;
  if (gross - transferFeeOf(gross, fee) < net || gross > U64_MAX) return null;
  return gross;
}

/** Setting `TOKEN_2022_TRANSFER_FEE_SUPPORT`. Unset or empty is off. Anything other than true/false is an error. */
export function parseTransferFeeSupport(raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "" || v === "false") return false;
  if (v === "true") return true;
  throw new Error("TOKEN_2022_TRANSFER_FEE_SUPPORT must be true or false");
}

/** Never throws. An invalid value is off, so a misconfiguration can only reject fee tokens, never accept them. */
export function transferFeeSupportFromEnv(raw: string | undefined): boolean {
  try {
    return parseTransferFeeSupport(raw);
  } catch {
    return false;
  }
}
