import { executeRejectionSchema, executeResponseSchema, orderResponseSchema, type ExecuteResponse, type OrderResponse } from "./types";

export const DEFAULT_JUPITER_BASE_URL = "https://api.jup.ag/swap/v2";

export type JupiterErrorCode = "rate_limited" | "timeout" | "network" | "http" | "malformed";

export class JupiterError extends Error {
  constructor(
    public code: JupiterErrorCode,
    public status?: number,
  ) {
    super(code);
  }
}

export interface JupiterClientOptions {
  baseUrl?: string;
  /** Optional. Documented tiers: keyless 0.5 rps, free key 1 rps (https://developers.jup.ag/docs/portal/rate-limits.md). */
  apiKey?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Minimum spacing between /order calls from this process. Defaults to the documented tier limit. */
  minOrderIntervalMs?: number;
  maxRetries?: number;
}

export type ExecuteOutcome =
  | { kind: "success"; response: ExecuteResponse }
  | { kind: "failed"; response: ExecuteResponse }
  /** HTTP 400: Jupiter rejected the request. */
  | { kind: "rejected"; code: number | null; error: string | null };

const MAX_BACKOFF_MS = 5000;

/**
 * Server side adapter for Jupiter Swap API V2 `/order` and `/execute`. Routing and execution only:
 * nothing here is used for prices, liquidity, volume or token metadata.
 * Throttling is per process. Serverless instances do not share it, so 429 handling stays mandatory.
 */
export class JupiterClient {
  private baseUrl: string;
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private minOrderIntervalMs: number;
  private maxRetries: number;
  private gate: Promise<void> = Promise.resolve();
  private lastOrderAt = 0;

  constructor(private opts: JupiterClientOptions = {}) {
    this.baseUrl = (opts.baseUrl || DEFAULT_JUPITER_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => Date.now());
    this.minOrderIntervalMs = opts.minOrderIntervalMs ?? (opts.apiKey ? 1000 : 2000);
    this.maxRetries = opts.maxRetries ?? 2;
  }

  private headers(json: boolean): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.opts.apiKey) h["x-api-key"] = this.opts.apiKey;
    if (json) h["content-type"] = "application/json";
    return h;
  }

  /** Serializes /order calls and spaces them out. The execute bucket is separate and not throttled. */
  private async throttleOrder(): Promise<void> {
    const prev = this.gate;
    let release!: () => void;
    this.gate = new Promise<void>((r) => (release = r));
    await prev;
    const wait = this.lastOrderAt + this.minOrderIntervalMs - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastOrderAt = this.now();
    release();
  }

  private backoffMs(res: Response, attempt: number): number {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const fromHeader = Number.isFinite(reset) && reset > 0 ? reset * 1000 - this.now() : NaN;
    const ms = Number.isFinite(fromHeader) ? fromHeader : 1000 * (attempt + 1);
    return Math.min(Math.max(ms, 250), MAX_BACKOFF_MS);
  }

  private async request(url: string, init: RequestInit, timeoutMs: number, throttle: boolean): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (throttle) await this.throttleOrder();
      let res: Response;
      try {
        res = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
      } catch (e) {
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        throw new JupiterError(timedOut ? "timeout" : "network");
      }
      // 429 means the request was not processed, so a bounded retry is safe for both endpoints.
      if (res.status === 429) {
        if (attempt >= this.maxRetries) throw new JupiterError("rate_limited", 429);
        await this.sleep(this.backoffMs(res, attempt));
        continue;
      }
      return res;
    }
  }

  /** `taker` omitted returns a quote without a transaction (route feasibility check only). */
  async getOrder(params: { inputMint: string; outputMint: string; amount: string; taker?: string; receiver?: string; excludeRouters?: string }): Promise<OrderResponse> {
    const qs = new URLSearchParams({ inputMint: params.inputMint, outputMint: params.outputMint, amount: params.amount });
    if (params.taker) qs.set("taker", params.taker);
    if (params.receiver) qs.set("receiver", params.receiver);
    if (params.excludeRouters) qs.set("excludeRouters", params.excludeRouters);
    const res = await this.request(`${this.baseUrl}/order?${qs}`, { method: "GET", headers: this.headers(false) }, 10_000, true);
    if (!res.ok) throw new JupiterError("http", res.status);
    const parsed = orderResponseSchema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new JupiterError("malformed");
    return parsed.data;
  }

  /**
   * Never retried after a timeout or 5xx: the outcome is ambiguous and must be reconciled on chain.
   * Throws JupiterError for every ambiguous case.
   */
  async execute(params: { signedTransaction: string; requestId: string }): Promise<ExecuteOutcome> {
    const res = await this.request(
      `${this.baseUrl}/execute`,
      { method: "POST", headers: this.headers(true), body: JSON.stringify(params) },
      30_000,
      false,
    );
    const body: unknown = await res.json().catch(() => undefined);
    if (res.status === 400) {
      const r = executeRejectionSchema.safeParse(body);
      return { kind: "rejected", code: r.success ? (r.data.code ?? null) : null, error: r.success ? (r.data.error ?? null) : null };
    }
    if (!res.ok) throw new JupiterError("http", res.status);
    const parsed = executeResponseSchema.safeParse(body);
    if (!parsed.success) throw new JupiterError("malformed");
    return { kind: parsed.data.status === "Success" ? "success" : "failed", response: parsed.data };
  }
}
