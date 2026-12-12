import { describe, expect, it } from "vitest";
import { executeFailure, SESSION_ENDED_MESSAGE } from "@/lib/payments/execute-failure";

describe("executeFailure", () => {
  it("uses the exact session ended text on 401", () => {
    expect(SESSION_ENDED_MESSAGE).toBe("Your session ended. Sign in again to continue. Nothing was charged.");
    expect(executeFailure({ status: 401, data: { message: "Sign in to continue." } }, "x")).toEqual({ sessionEnded: true, message: SESSION_ENDED_MESSAGE });
    expect(executeFailure({ data: { error: "unauthorized" } }, "x").sessionEnded).toBe(true);
  });
  it("passes other failures through", () => {
    expect(executeFailure({ status: 404, data: { message: "Payment not found." } }, "x")).toEqual({ sessionEnded: false, message: "Payment not found." });
    expect(executeFailure({ status: 500, data: {} }, "fallback")).toEqual({ sessionEnded: false, message: "fallback" });
  });
});
