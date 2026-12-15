import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { PDFDocument } from "pdf-lib";
import { formatWhen, type ReceiptModel, type StatusTone } from "@/lib/receipt/model";
import { zigzagPoints } from "@/lib/receipt/zigzag";
import { receiptFonts } from "./fonts";

const WIDTH = 900;
const OUTER = 40;
const PAPER_PAD = 52;
const TOOTH = 22;
const COLORS = { page: "#09090b", paper: "#fafaf7", ink: "#09090b", muted: "#71717a", dash: "#d4d4d8", lime: "#b6ff2e", cyan: "#38bdf8" };
const TONE: Record<StatusTone, string> = { success: "#3f6212", pending: "#0369a1", warn: "#b45309", danger: "#b91c1c" };

/** Characters that fit on one line of a value, a safe low estimate so the image is never too short. */
const LINE_CHARS = 38;
const wrapLines = (text: string): string[] => {
  const out: string[] = [];
  for (const part of text.split("\n")) {
    let line = "";
    for (const word of part.split(" ")) {
      // A word longer than a line (a signature) is cut into full lines.
      let w = word;
      while (w.length > LINE_CHARS) {
        if (line) out.push(line);
        out.push(w.slice(0, LINE_CHARS));
        w = w.slice(LINE_CHARS);
        line = "";
      }
      if (line && line.length + 1 + w.length > LINE_CHARS) {
        out.push(line);
        line = w;
      } else line = line ? `${line} ${w}` : w;
    }
    out.push(line);
  }
  return out;
};

const LOGO_WIDTH = 180;
const LOGO_HEIGHT = 30;
let brandLogoCache: Promise<string> | undefined;
/** The Paydeck logo as a data URL, read from disk once. */
function loadBrandLogo(): Promise<string> {
  brandLogoCache ??= readFile(path.join(process.cwd(), "public", "brand", "paydeck-logo.svg")).then((b) => `data:image/svg+xml;base64,${b.toString("base64")}`);
  return brandLogoCache;
}

/** Small print under the rows, only when a token logo from CoinGecko is drawn. Text only, no logo fetch. */
export const RECEIPT_ATTRIBUTION = "Powered by CoinGecko API";
const ATTRIBUTION_HEIGHT = 40;

function heightFor(model: ReceiptModel, attribution: boolean): number {
  const rows = model.file.reduce((sum, r) => sum + 30 + 34 * wrapLines(r.value).length + 44, 0);
  return OUTER * 2 + 14 + PAPER_PAD * 2 + 70 + 215 + rows + (attribution ? ATTRIBUTION_HEIGHT : 0) + TOOTH;
}

/** The receipt as a PNG. Light paper with a lime and cyan strip and a torn bottom edge on the Paydeck charcoal page. Times are UTC. */
export async function renderReceiptPng(model: ReceiptModel, logoDataUrl: string | null = null): Promise<Uint8Array> {
  const height = heightFor(model, logoDataUrl !== null);
  const paperWidth = WIDTH - OUTER * 2;
  const tone = TONE[model.status.tone];
  const letter = model.token.symbol.slice(0, 1).toUpperCase();
  const brandLogo = await loadBrandLogo();
  const jsx = (
    <div style={{ display: "flex", flexDirection: "column", width: WIDTH, height, background: COLORS.page, padding: OUTER, fontFamily: "Inter" }}>
      <div style={{ display: "flex", flexDirection: "column", width: paperWidth, flexGrow: 1, background: COLORS.paper, borderTopLeftRadius: 18, borderTopRightRadius: 18 }}>
        <div style={{ display: "flex", height: 14, width: "100%", borderTopLeftRadius: 18, borderTopRightRadius: 18, backgroundImage: `linear-gradient(90deg, ${COLORS.lime}, ${COLORS.cyan})` }} />
        <div style={{ display: "flex", flexDirection: "column", padding: PAPER_PAD, flexGrow: 1 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 70 }}>
            {/* The logo has white letters, so it sits on a charcoal chip on the light paper. */}
            <div style={{ display: "flex", alignItems: "center", background: COLORS.ink, borderRadius: 12, padding: "12px 16px" }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain img elements */}
              <img src={brandLogo} width={LOGO_WIDTH} height={LOGO_HEIGHT} alt="Paydeck" style={{ width: LOGO_WIDTH, height: LOGO_HEIGHT }} />
            </div>
            <div style={{ display: "flex", alignItems: "center" }}>
              {logoDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain img elements
                <img src={logoDataUrl} width={40} height={40} alt="" style={{ width: 40, height: 40, borderRadius: 20, marginRight: 10 }} />
              ) : (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 40, height: 40, borderRadius: 20, background: COLORS.ink, color: COLORS.lime, fontSize: 22, fontWeight: 700, marginRight: 10 }}>{letter}</div>
              )}
              <div style={{ display: "flex", fontSize: 26, fontWeight: 700, color: COLORS.ink }}>{model.token.symbol}</div>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 40, paddingBottom: 40 }}>
            {model.amount && <div style={{ display: "flex", fontSize: 60, fontWeight: 700, color: COLORS.ink }}>{model.amount}</div>}
            <div style={{ display: "flex", fontSize: 24, color: COLORS.muted, marginTop: 12 }}>{formatWhen(model.iso, "UTC")}</div>
            <div style={{ display: "flex", fontSize: 24, fontWeight: 700, color: tone, marginTop: 14 }}>{model.status.label}</div>
          </div>
          {model.file.map((r) => (
            <div key={r.id} style={{ display: "flex", flexDirection: "column", borderTop: `2px dashed ${COLORS.dash}`, paddingTop: 20, paddingBottom: 22 }}>
              <div style={{ display: "flex", fontSize: 20, color: COLORS.muted, marginBottom: 6 }}>{r.label}</div>
              {wrapLines(r.value).map((line, i) => (
                <div key={i} style={{ display: "flex", fontSize: 27, fontWeight: 700, color: COLORS.ink, lineHeight: 1.25 }}>{line}</div>
              ))}
            </div>
          ))}
          {logoDataUrl && <div style={{ display: "flex", justifyContent: "center", fontSize: 18, color: COLORS.muted, marginTop: 6 }}>{RECEIPT_ATTRIBUTION}</div>}
        </div>
      </div>
      <svg width={paperWidth} height={TOOTH} viewBox={`0 0 ${paperWidth} ${TOOTH}`} xmlns="http://www.w3.org/2000/svg">
        <polygon points={zigzagPoints(paperWidth, TOOTH, TOOTH)} fill={COLORS.paper} />
      </svg>
    </div>
  );
  const res = new ImageResponse(jsx, { width: WIDTH, height, fonts: await receiptFonts() });
  return new Uint8Array(await res.arrayBuffer());
}

/** A one page PDF with the receipt PNG filling the page. */
export async function renderReceiptPdf(png: Uint8Array, reference: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Paydeck receipt ${reference}`);
  doc.setProducer("Paydeck");
  doc.setCreator("Paydeck");
  const image = await doc.embedPng(png);
  const width = 420;
  const height = (width * image.height) / image.width;
  const page = doc.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });
  return doc.save();
}
