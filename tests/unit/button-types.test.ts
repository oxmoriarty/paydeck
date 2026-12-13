import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { COPY_MANUAL_MESSAGE, copyText } from "@/features/account/copy-text";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
function walk(d: string): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".tsx") ? [path.join(d, e.name)] : [],
  );
}
/** Opening tags of every <Button> and <button> with their attribute text. */
function tags(src: string): string[] {
  const out: string[] = [];
  const re = /<(Button|button)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    let j = m.index + m[0].length;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0 && src[j - 1] !== "=") break;
    }
    out.push(src.slice(m.index, j));
  }
  return out;
}
const files = walk(path.join(root, "src"));

describe("button types", () => {
  it("the shared Button defaults to type button and passes the type through", () => {
    const ui = read("src/components/ui.tsx");
    expect(ui).toMatch(/type = "button"/);
    expect(ui).toMatch(/<button type=\{type\}/);
  });

  it("every Button or button in a file with a form has an explicit type or an onClick", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      if (!/<form\b/.test(src) || f.endsWith("ui.tsx")) continue;
      for (const t of tags(src)) {
        const typed = /\stype=/.test(t);
        expect(typed || /\sonClick=/.test(t), `${path.relative(root, f)}: ${t.replace(/\s+/g, " ").slice(0, 80)}`).toBe(true);
      }
    }
  });

  it("raw <button> elements always declare a type", () => {
    for (const f of files) {
      for (const t of tags(readFileSync(f, "utf8"))) {
        if (t.startsWith("<button")) expect(t, path.relative(root, f)).toMatch(/\stype=/);
      }
    }
  });

  it("each form has a submit button with an explicit type=submit", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const forms = (src.match(/<form\b/g) ?? []).length;
      if (!forms) continue;
      expect((src.match(/type="submit"/g) ?? []).length, path.relative(root, f)).toBeGreaterThanOrEqual(forms);
    }
  });
});

describe("invoice success panel", () => {
  const src = read("src/features/invoices/invoice-form.tsx");
  const formStart = src.indexOf("<form");
  const panel = src.slice(src.indexOf("if (created)"), formStart);

  it("renders outside the form and has no submit control", () => {
    expect(src.indexOf("<CopyLink")).toBeLessThan(formStart);
    expect(src.slice(formStart)).not.toMatch(/<CopyLink|created\./);
    expect(panel).not.toMatch(/type="submit"/);
    expect(panel).toMatch(/Create another invoice/);
  });

  it("copy link button is type button", () => {
    expect(read("src/features/account/copy-link.tsx")).toMatch(/<Button type="button"/);
  });
});

describe("copyText", () => {
  it("reports copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    expect(await copyText("https://x/i/1", { writeText })).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://x/i/1");
  });
  it("reports failed on rejection or missing clipboard", async () => {
    expect(await copyText("a", { writeText: vi.fn().mockRejectedValue(new Error("denied")) })).toBe("failed");
    expect(await copyText("a", undefined)).toBe("failed");
    expect(COPY_MANUAL_MESSAGE).toBe("Copy the link manually.");
  });
});
