#!/usr/bin/env node
// Read-only configuration check. Prints presence and validity only, never values.
// Usage: npm run config:check   (reads .env.local if present, then the process environment)
import { existsSync } from "node:fs";
import { checkConfig, formatReport, missingRequired } from "../src/lib/config-check.ts";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const results = checkConfig(process.env);
console.log(formatReport(results, process.env));
process.exit(missingRequired(results).length === 0 && results.every((g) => g.ok) ? 0 : 1);
