import { describe, expect, it } from "vitest";
import { formatCompletion, resetView } from "@/features/passkey/reset-view";

const pending = { completesAt: "2030-01-03T10:00:00.000Z", requestedAt: "2030-01-01T10:00:00.000Z" };

describe("passkey reset view mapping", () => {
  it("is hidden when the state is unknown or unavailable", () => {
    expect(resetView(null, true)).toBe("hidden");
    expect(resetView({ available: false }, true)).toBe("hidden");
  });
  it("offers the lost passkey link only while the check is on", () => {
    expect(resetView({ available: true, pending: null, completed: false }, true)).toBe("idle");
    expect(resetView({ available: true, pending: null, completed: false }, false)).toBe("hidden");
  });
  it("shows waiting whenever a reset is pending", () => {
    expect(resetView({ available: true, pending }, true)).toBe("waiting");
  });
  it("shows completed after a reset finished", () => {
    expect(resetView({ available: true, pending: null, completed: true }, false)).toBe("completed");
  });
  it("formats the completion time", () => {
    expect(formatCompletion("bad")).toBe("");
    expect(formatCompletion(pending.completesAt, "en-US")).toContain("2030");
  });
});
