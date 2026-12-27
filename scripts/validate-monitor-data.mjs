import { readFileSync } from "node:fs";
import { validateSnapshot } from "./snapshot-validation.mjs";

const payload = JSON.parse(readFileSync("data/products.json", "utf8"));
const configured = process.argv.includes("--check-sources")
  ? JSON.parse(readFileSync("monitor/sources.json", "utf8")) : undefined;
const errors = validateSnapshot(payload, configured);
if (errors.length) {
  for (const message of errors) console.error(message);
  process.exitCode = 1;
} else {
  console.log(`Validated ${payload.products.length} monitor records`);
}
