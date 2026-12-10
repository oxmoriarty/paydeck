import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const raw = readFileSync(join(process.cwd(), ".github/workflows/reconcile.yml"), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wf = parse(raw) as any;
const jobs = [
  { name: "reconcile", url: "PAYDECK_RECONCILE_URL", group: "paydeck-reconcile" },
  { name: "recovery", url: "PAYDECK_RECOVERY_URL", group: "paydeck-recovery" },
];
const stepsOf = (j: { steps: { run?: string }[] }) => j.steps.map((s) => s.run ?? "").join("\n");

describe("reconcile GitHub Actions workflow", () => {
  it("runs every five minutes and on manual dispatch", () => {
    expect(wf.on.schedule).toEqual([{ cron: "*/5 * * * *" }]);
    expect(Object.keys(wf.on)).toContain("workflow_dispatch");
  });

  it("has exactly the reconcile and recovery jobs, independent of each other", () => {
    expect(Object.keys(wf.jobs).sort()).toEqual(["reconcile", "recovery"]);
    for (const j of Object.values(wf.jobs) as { needs?: unknown; if?: unknown }[]) {
      expect(j.needs).toBeUndefined();
      expect(j.if).toBeUndefined();
    }
  });

  it("has no token permissions", () => {
    expect(wf.permissions).toEqual({});
    expect(wf.concurrency).toBeUndefined();
  });

  it("keeps the Vercel daily crons unchanged", () => {
    const v = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
    expect(v.crons).toEqual([
      { path: "/api/internal/payments/reconcile", schedule: "0 4 * * *" },
      { path: "/api/internal/wallet-recovery/complete", schedule: "30 4 * * *" },
    ]);
  });

  it("references only the three documented secrets and hardcodes no credentials", () => {
    const refs = [...raw.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    expect(new Set(refs)).toEqual(new Set(["PAYDECK_RECONCILE_URL", "PAYDECK_RECOVERY_URL", "RECONCILE_SECRET"]));
    expect(raw).not.toMatch(/https?:\/\/(?!docs)[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it("skips recovery with a visible warning annotation only when its optional URL is unset", () => {
    const r = stepsOf(wf.jobs.recovery);
    expect(r).toContain("::warning::PAYDECK_RECOVERY_URL is not set, skipping");
    expect(r).not.toContain("::notice::");
    expect(r).toMatch(/exit 0/);
    expect(stepsOf(wf.jobs.reconcile)).not.toMatch(/exit 0/);
  });

  for (const c of jobs) {
    describe(`${c.name} job`, () => {
      const job = wf.jobs[c.name];
      const run = stepsOf(job);

      it("has a job timeout of at most 10 minutes", () => {
        expect(job["timeout-minutes"]).toBeGreaterThan(0);
        expect(job["timeout-minutes"]).toBeLessThanOrEqual(10);
      });

      it("serializes runs in its own group without cancelling a running sweep", () => {
        expect(job.concurrency.group).toBe(c.group);
        expect(job.concurrency["cancel-in-progress"]).toBe(false);
      });

      it("uses no third-party or marketplace actions", () => {
        expect(job.steps.every((s: { uses?: string }) => s.uses === undefined)).toBe(true);
      });

      it("sends the secret only in the Authorization header with POST", () => {
        const step = job.steps.find((s: { run?: string }) => s.run);
        expect(step.env.RECONCILE_SECRET).toBe("${{ secrets.RECONCILE_SECRET }}");
        expect(step.env[c.url]).toBe(`\${{ secrets.${c.url} }}`);
        expect(run).toContain("--request POST");
        expect(run).toContain("Authorization: Bearer %s");
        expect(run).toContain(`"$${c.url}"`);
        expect(run).toContain("--max-time");
        expect(run).toContain("--config -");
      });

      it("never puts the secret in a URL, query, argument or log", () => {
        expect(run).not.toMatch(/\?[^"'\s]*(secret|token|key)/i);
        expect(run).not.toMatch(/-H\s+"Authorization/);
        expect(run).not.toMatch(/[A-Za-z]+:\/\/\S*\$\{?RECONCILE_SECRET/);
        expect(run).not.toContain("secrets.");
        expect(run).not.toMatch(/echo[^\n]*\$\{?(RECONCILE_SECRET|PAYDECK_RECONCILE_URL|PAYDECK_RECOVERY_URL)/);
        expect(run).not.toContain("set -x");
      });

      it("fails on missing secret, non https url and non 2xx responses", () => {
        expect(run).toContain("RECONCILE_SECRET");
        expect(run).toMatch(/exit 1/);
        expect(run).toContain("https://*");
        expect(run).toContain("2??");
      });
    });
  }
});
