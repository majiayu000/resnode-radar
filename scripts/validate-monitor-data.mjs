import { isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { validateSnapshot } from "./snapshot-validation.mjs";

const args = process.argv.slice(2);
const unexpected = args.find((arg) => arg !== "--check-sources");
if (unexpected !== undefined) {
  console.error(`Unexpected argument: ${JSON.stringify(unexpected)}`);
  console.error("Usage: node scripts/validate-monitor-data.mjs [--check-sources]");
  process.exit(2);
}

function readJson(path) {
  const bytes = readFileSync(path);
  if (!isUtf8(bytes)) {
    console.error(`${path} must contain valid UTF-8`);
    process.exit(1);
  }
  return JSON.parse(bytes.toString("utf8"));
}

const payload = readJson("data/products.json");
const configured = args.includes("--check-sources")
  ? readJson("monitor/sources.json") : undefined;
const errors = validateSnapshot(payload, configured);
if (errors.length) {
  for (const message of errors) console.error(message);
  process.exitCode = 1;
} else {
  console.log(`Validated ${payload.products.length} monitor records`);
}
