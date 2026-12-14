import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ActivityItem } from "@/lib/invoices/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyAddressButton } from "@/features/activity/copy-address-button";
import { lookupActivityTokens } from "@/features/activity/lookup";
import { MarketService } from "@/lib/market/service";
import { buildRow, mintsNeedingDecimals, dateColumn, groupLabel, groupRows, mintsForLogos, rowTone, signFor, statusLabel, WRAPPED_SOL } from "@/features/activity/logic";
import { pageTitle } from "@/features/shell/nav";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const item = (o: Partial<ActivityItem> = {}): ActivityItem => ({
  reference: "r1",
  payment_status: "confirmed",
  created_at: "2026-03-25T12:10:00Z",
  direction: "sent",
  received_usdc_base_units: "12340000",
  input_mint: USDC,
  input_amount_base_units: "12340000",
  invoice_reference: null,
  counterparty_username: "ana",
  ...o,
});

describe("row type and details", () => {
  it("Sent to a Paydeck user", () => {
    const r = buildRow(item(), USDC, {});
    expect(r.type).toBe("Sent");
    expect(r.details).toBe("To: @ana");
    expect(r.amount).toBe("-12.34 USDC");
    expect(r.tone).toBe("out");
    expect(r.route).toBeNull();
  });
  it("Received shows From and a plus sign", () => {
    const r = buildRow(item({ direction: "received", counterparty_username: "bo" }), USDC, {});
    expect(r.type).toBe("Received");
    expect(r.details).toBe("From: @bo");
    expect(r.amount).toBe("+12.34 USDC");
    expect(r.tone).toBe("in");
  });
  it("a guest wallet is named as such", () => {
    expect(buildRow(item({ counterparty_username: null }), USDC, {}).details).toBe("To: Guest wallet");
  });
  it("an invoice payment adds the invoice number", () => {
    expect(buildRow(item({ invoice_reference: "INV-7" }), USDC, {}).details).toBe("To: @ana · Invoice INV-7");
  });
  it("Send as is shows the exact token", () => {
    const r = buildRow(item({ input_mint: BONK, output_mint: BONK, output_symbol: "BONK", output_decimals: 5, received_usdc_base_units: "150000", input_amount_base_units: "150000" }), USDC, {});
    expect(r.amount).toBe("-1.5 BONK");
    expect(r.route).toBeNull();
    expect(r.logo.symbol).toBe("BONK");
  });
  it("Convert to USDC shows the route, token out, and USDC received", () => {
    const r = buildRow(item({ input_mint: WRAPPED_SOL, input_amount_base_units: "100000000", output_mint: USDC }), USDC, { [WRAPPED_SOL]: "https://coin-images.coingecko.com/sol.png" });
    expect(r.type).toBe("Sent");
    expect(r.route).toBe("SOL -> USDC");
    expect(r.amount).toBe("-0.1 SOL");
    expect(r.secondary).toBe("12.34 USDC received");
    expect(r.routeLogos?.[0].imageUrl).toContain("sol.png");
  });
  it("Convert from a token with unknown decimals shows the USDC amount only", () => {
    const r = buildRow(item({ input_mint: BONK, input_amount_base_units: "5" }), USDC, {});
    expect(r.route).toBe("DezX...B263 -> USDC");
    expect(r.amount).toBe("-12.34 USDC");
    expect(r.secondary).toBeNull();
  });
  it("a received payment is never shown as a conversion", () => {
    expect(buildRow(item({ direction: "received", input_mint: WRAPPED_SOL }), USDC, {}).route).toBeNull();
  });
  it("a missing amount shows a dash", () => {
    expect(buildRow(item({ received_usdc_base_units: null }), USDC, {}).amount).toBe("-");
  });
});

describe("status, sign and colour", () => {
  it("shows no label when confirmed", () => expect(statusLabel("confirmed")).toBeNull());
  it("maps the other statuses", () => {
    expect(["submitted", "confirming", "failed", "expired", "requires_review", "underpaid"].map(statusLabel)).toEqual(["Pending", "Pending", "Failed", "Expired", "Needs review", "Underpaid"]);
  });
  it("sign follows direction", () => {
    expect(signFor("sent")).toBe("-");
    expect(signFor("received")).toBe("+");
  });
  it("only confirmed rows are coloured, the rest are muted", () => {
    expect(rowTone("received", "confirmed")).toBe("in");
    expect(rowTone("sent", "confirmed")).toBe("out");
    expect(rowTone("received", "failed")).toBe("muted");
    expect(rowTone("sent", "confirming")).toBe("muted");
    expect(buildRow(item({ payment_status: "failed" }), USDC, {}).statusLabel).toBe("Failed");
  });
});

describe("dates in a time zone", () => {
  const now = Date.parse("2026-03-25T23:30:00Z");
  it("shows the time for today and a short date otherwise", () => {
    expect(dateColumn("2026-03-25T14:10:00Z", now, "UTC")).toBe("14:10");
    expect(dateColumn("2026-03-20T09:00:00Z", now, "UTC")).toBe("20 Mar");
    expect(dateColumn("2025-12-02T09:00:00Z", now, "UTC")).toBe("2 Dec 2025");
  });
  it("uses the given time zone for the day and the time", () => {
    // 23:30Z is already 26 Mar in Tokyo (UTC+9), so a 25 Mar 14:10Z payment is yesterday there at 23:10.
    expect(dateColumn("2026-03-25T14:10:00Z", now, "Asia/Tokyo")).toBe("25 Mar");
    expect(groupLabel("2026-03-25T14:10:00Z", now, "Asia/Tokyo")).toBe("YESTERDAY");
    expect(groupLabel("2026-03-25T14:10:00Z", now, "UTC")).toBe("TODAY");
    expect(dateColumn("2026-03-26T00:05:00Z", now, "Asia/Tokyo")).toBe("09:05");
  });
  it("uses 24 hour time without a 24:xx midnight", () => {
    expect(dateColumn("2026-03-25T00:05:00Z", now, "UTC")).toBe("00:05");
  });
  it("labels Today, Yesterday and short dates", () => {
    expect(groupLabel("2026-03-24T01:00:00Z", now, "UTC")).toBe("YESTERDAY");
    expect(groupLabel("2026-03-10T01:00:00Z", now, "UTC")).toBe("10 MAR");
  });
  it("groups consecutive rows by local day", () => {
    const rows = [
      { createdAt: "2026-03-25T20:00:00Z" },
      { createdAt: "2026-03-25T01:00:00Z" },
      { createdAt: "2026-03-24T10:00:00Z" },
      { createdAt: "2026-03-01T10:00:00Z" },
    ];
    const g = groupRows(rows, now, "UTC");
    expect(g.map((x) => [x.label, x.rows.length])).toEqual([["TODAY", 2], ["YESTERDAY", 1], ["1 MAR", 1]]);
  });
});

describe("logo lookups", () => {
  it("collects distinct mints and caps them", () => {
    const items = [item(), item({ input_mint: WRAPPED_SOL }), item({ output_mint: BONK, output_symbol: "BONK", input_mint: BONK })];
    expect(mintsForLogos(items, USDC).sort()).toEqual([BONK, USDC, WRAPPED_SOL].sort());
    expect(mintsForLogos(items, USDC, 1)).toHaveLength(1);
  });
});

describe("page source", () => {
  const list = read("src/features/activity/activity-list.tsx");
  const page = read("src/app/app/activity/page.tsx");
  it("each row links to its receipt", () => {
    expect(list.match(/href=\{`\/receipt\/\$\{r\.reference\}`\}/g)?.length).toBe(2);
  });
  it("has the Transactions card, the headers and the empty text", () => {
    expect(list).toContain("Transactions");
    for (const h of ["Date", "Type", "Details", "Result"]) expect(list).toContain(`>${h}</th>`);
    expect(list).toContain("No activity yet.");
  });
  it("phones get a back arrow to Home and a centred Activity title", () => {
    expect(list).toContain('href="/app"');
    expect(list).toContain("ArrowLeft");
    expect(list).toContain(">Activity</p>");
  });
  it("uses the shared token logo and the existing data source", () => {
    expect(list).toContain("TokenLogo");
    expect(page).toContain("invoiceStore().activity(user.id, LIMIT)");
  });
  it("adds none of the features Paydeck lacks", () => {
    for (const w of [/staking/i, /swap/i, /rewards/i, /notification/i, /kebab/i, /solflare/i, /MoreVertical|EllipsisVertical/]) {
      expect(list).not.toMatch(w);
      expect(page).not.toMatch(w);
    }
  });
  it("the desktop top bar shows the page title", () => expect(pageTitle("/app/activity")).toBe("Activity"));
  it("has no em dashes", () => {
    expect(list + page + read("src/features/activity/logic.ts")).not.toContain("\u2014");
  });
});

const ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAbCd";
const ADDR2 = "FyqYtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgEGGsR";

describe("counterparty address", () => {
  it("a guest payer shows From with the short address and offers the full address to copy", () => {
    const r = buildRow(item({ direction: "received", counterparty_username: null, counterparty_address: ADDR }), USDC, {});
    expect(r.details).toBe(`From: ${ADDR.slice(0, 4)}...${ADDR.slice(-4)}`);
    expect(r.copyAddress).toBe(ADDR);
  });
  it("a payment to a plain address shows To with the short address", () => {
    const r = buildRow(item({ counterparty_username: null, counterparty_address: ADDR2 }), USDC, {});
    expect(r.details).toBe(`To: ${ADDR2.slice(0, 4)}...${ADDR2.slice(-4)}`);
    expect(r.copyAddress).toBe(ADDR2);
  });
  it("a Paydeck username wins over the address and nothing is offered to copy", () => {
    const r = buildRow(item({ counterparty_username: "ana", counterparty_address: ADDR }), USDC, {});
    expect(r.details).toBe("To: @ana");
    expect(r.copyAddress).toBeNull();
  });
  it("keeps Guest wallet when the address is absent (migration not applied)", () => {
    const r = buildRow(item({ counterparty_username: null }), USDC, {});
    expect(r.details).toBe("To: Guest wallet");
    expect(r.copyAddress).toBeNull();
  });
  it("keeps the invoice number after the address", () => {
    expect(buildRow(item({ counterparty_username: null, counterparty_address: ADDR, invoice_reference: "INV-1" }), USDC, {}).details).toContain(" · Invoice INV-1");
  });
});

describe("paying token details", () => {
  const bonkRow = item({ input_mint: BONK, input_amount_base_units: "54600000", output_mint: USDC });
  it("saved details win over the lookup", () => {
    const r = buildRow({ ...bonkRow, input_symbol: "BONK", input_name: "Bonk", input_decimals: 5 }, USDC, { [BONK]: "https://coin-images.coingecko.com/bonk.png" }, { [BONK]: { symbol: "WRONG", decimals: 2 } });
    expect(r.route).toBe("BONK -> USDC");
    expect(r.amount).toBe("-546 BONK");
    expect(r.secondary).toBe("12.34 USDC received");
    expect(r.logo.imageUrl).toContain("bonk.png");
  });
  it("an older row uses the lookup for symbol and decimals", () => {
    const r = buildRow(bonkRow, USDC, { [BONK]: "https://coin-images.coingecko.com/bonk.png" }, { [BONK]: { symbol: "BONK", name: "Bonk", decimals: 5 } });
    expect(r.route).toBe("BONK -> USDC");
    expect(r.amount).toBe("-546 BONK");
  });
  it("a failed lookup keeps the short mint and the USDC amount", () => {
    const r = buildRow(bonkRow, USDC, {}, {});
    expect(r.route).toBe("DezX...B263 -> USDC");
    expect(r.amount).toBe("-12.34 USDC");
  });
  it("mints needing decimals skip saved, SOL and USDC rows", () => {
    const items = [bonkRow, item({ input_mint: WRAPPED_SOL, output_mint: USDC }), item({ input_mint: BONK, input_decimals: 5 }), item()];
    expect(mintsNeedingDecimals(items, USDC)).toEqual([BONK]);
  });
});

describe("lookup at page load", () => {
  const rows = [
    item({ input_mint: BONK, input_amount_base_units: "54600000", output_mint: USDC }),
    item({ input_mint: WRAPPED_SOL, input_amount_base_units: "100000000", output_mint: USDC }),
    item({ input_mint: BONK, input_amount_base_units: "1", output_mint: USDC }),
  ];
  it("makes one identity batch and one decimals call for all rows", async () => {
    const identities = vi.fn(async (m: string[]) => new Map(m.map((x) => [x, { symbol: x === BONK ? "BONK" : "T", name: "n", imageUrl: `https://coin-images.coingecko.com/${x}.png` }])));
    const decimals = vi.fn(async (m: string[]) => new Map(m.map((x) => [x, 5])));
    const out = await lookupActivityTokens(rows, USDC, { identities, decimals });
    expect(identities).toHaveBeenCalledTimes(1);
    expect(decimals).toHaveBeenCalledTimes(1);
    expect(decimals).toHaveBeenCalledWith([BONK]);
    expect(out.details[BONK]).toEqual({ symbol: "BONK", name: "n", decimals: 5 });
    expect(out.logos[BONK]).toContain(BONK);
    expect(buildRow(rows[0], USDC, out.logos, out.details).amount).toBe("-546 BONK");
  });
  it("makes no calls when the rows need nothing", async () => {
    const identities = vi.fn();
    const decimals = vi.fn();
    await lookupActivityTokens([], USDC, { identities, decimals });
    expect(identities).not.toHaveBeenCalled();
    expect(decimals).not.toHaveBeenCalled();
  });
  it("makes no RPC call when every paying token has saved decimals", async () => {
    const identities = vi.fn(async () => new Map());
    const decimals = vi.fn();
    await lookupActivityTokens([item({ input_mint: BONK, input_decimals: 5, input_symbol: "BONK" })], USDC, { identities, decimals });
    expect(decimals).not.toHaveBeenCalled();
  });
  it("survives a provider that throws, even synchronously", async () => {
    const out = await lookupActivityTokens(rows, USDC, {
      identities: () => {
        throw new Error("not_configured");
      },
      decimals: async () => {
        throw new Error("rpc down");
      },
    });
    expect(out.logos[BONK]).toBeNull();
    expect(buildRow(rows[0], USDC, out.logos, out.details).route).toBe("DezX...B263 -> USDC");
  });
});

describe("MarketService.tokenIdentities", () => {
  it("asks CoinGecko once for many mints, caches the answer, and returns null for unknown mints", async () => {
    const tokensMulti = vi.fn(async (m: string[]) => m.filter((x) => x === BONK).map((address) => ({ address, symbol: "BONK", name: "Bonk", image_url: "https://coin-images.coingecko.com/bonk.png" })));
    const svc = new MarketService({ client: { tokensMulti } as never, fetchMints: (async () => []) as never });
    const first = await svc.tokenIdentities([BONK, USDC, BONK]);
    expect(tokensMulti).toHaveBeenCalledTimes(1);
    expect(first.get(BONK)).toEqual({ symbol: "BONK", name: "Bonk", imageUrl: "https://coin-images.coingecko.com/bonk.png" });
    expect(first.get(USDC)).toBeNull();
    await svc.tokenIdentities([BONK, USDC]);
    expect(tokensMulti).toHaveBeenCalledTimes(1);
  });
});

describe("copy control", () => {
  it("is a button with an accessible label", () => {
    const html = renderToStaticMarkup(createElement(CopyAddressButton, { address: ADDR }));
    expect(html).toContain('aria-label="Copy address"');
    expect(html).toContain('type="button"');
  });
  it("is never inside a row link", () => {
    const list = read("src/features/activity/activity-list.tsx");
    const links = list.match(/<Link[\s\S]*?<\/Link>/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) expect(l).not.toContain("CopyAddressButton");
    expect(list.match(/<CopyAddressButton/g)?.length).toBe(2);
  });
});
