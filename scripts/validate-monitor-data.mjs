import { readFileSync } from "node:fs";
import { validateSnapshot } from "./snapshot-validation.mjs";

const args = process.argv.slice(2);
const unexpected = args.find((arg) => arg !== "--check-sources");
if (unexpected !== undefined) {
  console.error(`Unexpected argument: ${JSON.stringify(unexpected)}`);
  console.error("Usage: node scripts/validate-monitor-data.mjs [--check-sources]");
  process.exit(2);
}

const payload = JSON.parse(readFileSync("data/products.json", "utf8"));
const configured = args.includes("--check-sources")
  ? JSON.parse(readFileSync("monitor/sources.json", "utf8")) : undefined;
const errors = validateSnapshot(payload, configured);
if (errors.length) {
  for (const message of errors) console.error(message);
  process.exitCode = 1;
} else {
  console.log(`Validated ${payload.products.length} monitor records`);
}
