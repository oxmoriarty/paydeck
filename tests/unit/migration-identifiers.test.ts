import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Supabase CLI parses `<version>_<name>.sql`, tracks the numeric version prefix in
 * supabase_migrations.schema_migrations and applies files in ascending version order.
 */
const dir = path.resolve(__dirname, "../../supabase/migrations");
const files = readdirSync(dir).filter((f) => !f.startsWith(".")).sort();

describe("migration identifiers", () => {
  it("every file is <14 digit version>_<snake_case_name>.sql", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(f).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
  });

  it("versions are unique and strictly ascending in filename order", () => {
    const versions = files.map((f) => f.slice(0, 14));
    expect(new Set(versions).size).toBe(versions.length);
    for (let i = 1; i < versions.length; i++) expect(versions[i] > versions[i - 1]).toBe(true);
  });

  it("names are unique", () => {
    const names = files.map((f) => f.slice(15));
    expect(new Set(names).size).toBe(names.length);
  });

  it("versions are valid calendar timestamps", () => {
    for (const f of files) {
      const v = f.slice(0, 14);
      const d = new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(8, 10)}:${v.slice(10, 12)}:${v.slice(12, 14)}Z`);
      expect(Number.isNaN(d.getTime())).toBe(false);
      expect(d.toISOString().replace(/\D/g, "").slice(0, 14)).toBe(v);
    }
  });
});
