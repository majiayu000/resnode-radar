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

function readJson(path, reviver) {
  const bytes = readFileSync(path);
  if (!isUtf8(bytes)) {
    console.error(`${path} must contain valid UTF-8`);
    process.exit(1);
  }
  return JSON.parse(bytes.toString("utf8"), reviver);
}

// JSON.parse can round a fraction to an integer before the stock checks see it.
// Keep the original token for invalid quantities; the schema then rejects it.
function preserveFractionalStock(key, value, context) {
  if (key !== "stockCount" || !Number.isSafeInteger(value) || !/[.e]/i.test(context.source)) return value;
  const [mantissa, exponent = "0"] = context.source.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const places = fraction.length - Number(exponent);
  return places > 0 && /[1-9]/.test((whole + fraction).slice(-places)) ? context.source : value;
}

const payload = readJson("data/products.json", preserveFractionalStock);
const configured = args.includes("--check-sources")
  ? readJson("monitor/sources.json") : undefined;
const errors = validateSnapshot(payload, configured);
if (errors.length) {
  for (const message of errors) console.error(message);
  process.exitCode = 1;
} else {
  console.log(`Validated ${payload.products.length} monitor records`);
}
