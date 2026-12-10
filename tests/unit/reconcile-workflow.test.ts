import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const raw = readFileSync(join(process.cwd(), ".github/workflows/reconcile.yml"), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wf = parse(raw) as any;
const job = wf.jobs.reconcile;
const run = job.steps.map((s: { run?: string }) => s.run ?? "").join("\n");

describe("reconcile GitHub Actions workflow", () => {
  it("runs every five minutes and on manual dispatch", () => {
    expect(wf.on.schedule).toEqual([{ cron: "*/5 * * * *" }]);
    expect(Object.keys(wf.on)).toContain("workflow_dispatch");
  });

  it("has no token permissions", () => {
    expect(wf.permissions).toEqual({});
    expect(job.permissions).toBeUndefined();
  });

  it("has a job timeout of at most 10 minutes", () => {
    expect(job["timeout-minutes"]).toBeGreaterThan(0);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(10);
  });

  it("serializes runs without cancelling a running sweep", () => {
    expect(wf.concurrency.group).toBeTruthy();
    expect(wf.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("uses no third-party or marketplace actions", () => {
    expect(job.steps.every((s: { uses?: string }) => s.uses === undefined)).toBe(true);
  });

  it("sends the secret only in the Authorization header with POST", () => {
    const step = job.steps.find((s: { run?: string }) => s.run);
    expect(step.env.RECONCILE_SECRET).toBe("${{ secrets.RECONCILE_SECRET }}");
    expect(step.env.PAYDECK_RECONCILE_URL).toBe("${{ secrets.PAYDECK_RECONCILE_URL }}");
    expect(run).toContain("--request POST");
    expect(run).toContain("Authorization: Bearer %s");
    expect(run).toContain('"$PAYDECK_RECONCILE_URL"');
    expect(run).toContain("--max-time");
  });

  it("never puts the secret in a URL, query or command line argument", () => {
    expect(run).not.toMatch(/\?[^"'\s]*(secret|token|key)/i);
    expect(run).not.toMatch(/-H\s+"Authorization/);
    expect(run).not.toMatch(/[A-Za-z]+:\/\/\S*\$\{?RECONCILE_SECRET/);
    expect(run).not.toContain("secrets.");
    expect(run).not.toMatch(/echo[^\n]*\$\{?(RECONCILE_SECRET|PAYDECK_RECONCILE_URL)/);
    expect(run).not.toContain("set -x");
  });

  it("only references the two documented secrets and hardcodes no credentials", () => {
    const refs = [...raw.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    expect(new Set(refs)).toEqual(new Set(["PAYDECK_RECONCILE_URL", "RECONCILE_SECRET"]));
    expect(raw).not.toMatch(/https?:\/\/(?!docs)[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it("fails on missing secrets and non 2xx responses", () => {
    expect(run).toContain("must both be set");
    expect(run).toMatch(/exit 1/);
    expect(run).toContain("2??");
  });

  it("keeps the Vercel daily crons unchanged", () => {
    const v = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
    expect(v.crons).toEqual([
      { path: "/api/internal/payments/reconcile", schedule: "0 4 * * *" },
      { path: "/api/internal/wallet-recovery/complete", schedule: "30 4 * * *" },
    ]);
  });
});
