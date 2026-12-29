import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const sources = [
  ...readdirSync(".", { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".js")),
  ...readdirSync("scripts", { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
];
for (const entry of sources) {
  const result = spawnSync(process.execPath, ["--check", resolve(entry.parentPath, entry.name)], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
