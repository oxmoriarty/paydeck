import { describe, expect, it } from "vitest";
import { checkUsername, normalizeUsername } from "@/lib/validation/username";

describe("username", () => {
  it("normalizes case and whitespace", () => {
    expect(normalizeUsername("  AliCe_01 ")).toBe("alice_01");
  });
  it("accepts valid names", () => {
    expect(checkUsername("Alice_01")).toEqual({ ok: true, normalized: "alice_01" });
  });
  it.each(["ab", "a".repeat(21), "has space", "dash-name", "émile", "name!", ""])("rejects %j", (v) => {
    expect(checkUsername(v)).toEqual({ ok: false, reason: "format" });
  });
  it("rejects reserved names after normalization", () => {
    expect(checkUsername("Paydeck")).toEqual({ ok: false, reason: "reserved" });
    expect(checkUsername("ADMIN")).toEqual({ ok: false, reason: "reserved" });
  });
});
