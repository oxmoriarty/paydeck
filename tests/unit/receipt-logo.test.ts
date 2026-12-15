import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { clearReceiptLogoCache, receiptLogoDataUrl } from "@/server/receipt/logo";

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const URL_OK = "https://coin-images.coingecko.com/coins/images/6319/large/usdc.png?1696506694";

const png = (headers: Record<string, string> = {}, body: Uint8Array = PNG) =>
  new Response(body as BodyInit, { status: 200, headers: { "content-type": "image/png", ...headers } });

describe("receiptLogoDataUrl", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    clearReceiptLogoCache();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("returns a data URL for an allowed host", async () => {
    fetchMock.mockResolvedValueOnce(png());
    const out = await receiptLogoDataUrl(URL_OK);
    expect(out).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never fetches a disallowed host, http or missing url", async () => {
    for (const u of ["https://evil.example/usdc.png", "http://coin-images.coingecko.com/a.png", "https://coin-images.coingecko.com.evil.example/a.png", null]) {
      expect(await receiptLogoDataUrl(u)).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("follows a redirect to another allowed host", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://assets.coingecko.com/x/usdc.png" } }));
    fetchMock.mockResolvedValueOnce(png());
    expect(await receiptLogoDataUrl(URL_OK)).toMatch(/^data:image\/png;base64,/);
    expect(fetchMock.mock.calls[1][0]).toBe("https://assets.coingecko.com/x/usdc.png");
  });

  it("rejects a redirect to another host", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://evil.example/usdc.png" } }));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an oversize body, declared or streamed", async () => {
    fetchMock.mockResolvedValueOnce(png({ "content-length": String(300 * 1024) }));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
    clearReceiptLogoCache();
    const big = new Uint8Array(300 * 1024);
    big.set(PNG);
    fetchMock.mockResolvedValueOnce(png({}, big));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
  });

  it("rejects unsupported content types and mismatching bytes", async () => {
    fetchMock.mockResolvedValueOnce(new Response(PNG as BodyInit, { headers: { "content-type": "image/webp" } }));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
    clearReceiptLogoCache();
    fetchMock.mockResolvedValueOnce(new Response("<svg/>", { headers: { "content-type": "image/png" } }));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
  });

  it("falls back on timeout or network error", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect(await receiptLogoDataUrl(URL_OK)).toBeNull();
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("caches a hit and a miss", async () => {
    fetchMock.mockResolvedValueOnce(png());
    await receiptLogoDataUrl(URL_OK);
    await receiptLogoDataUrl(URL_OK);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const other = "https://assets.coingecko.com/coins/images/1/large/b.png";
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await receiptLogoDataUrl(other)).toBeNull();
    expect(await receiptLogoDataUrl(other)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("expires a miss after a minute", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValueOnce(new Error("down"));
      await receiptLogoDataUrl(URL_OK);
      vi.advanceTimersByTime(61_000);
      fetchMock.mockResolvedValueOnce(png());
      expect(await receiptLogoDataUrl(URL_OK)).toMatch(/^data:image\/png/);
    } finally {
      vi.useRealTimers();
    }
  });
});
