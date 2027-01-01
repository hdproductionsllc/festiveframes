import { createHash } from "node:crypto";
import path from "node:path";

// Only fixed fixture metadata is exported. Never export test names, logs, error
// text, assertion values, stack traces, environments or request/response data.
function failedUnits(report, inventory, root) {
  const failures = [];
  let omitted = 0;
  if (!Array.isArray(report?.testResults)) return { failures, omitted };
  for (const file of report.testResults) {
    if (!Array.isArray(file?.assertionResults)) continue;
    for (const test of file.assertionResults) {
      if (test?.status !== "failed") continue;
      const relative = typeof file.name === "string"
        ? path.relative(root, file.name).replaceAll("\\", "/") : "";
      if (!/^src\/[a-zA-Z0-9_./-]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relative)
          || (!Object.hasOwn(inventory, relative) && relative !== "src/lib/pg-pool-options.test.ts") || typeof test.fullName !== "string") {
        omitted++;
        continue;
      }
      failures.push({ file: relative, nameSHA256: createHash("sha256").update(test.fullName).digest("hex") });
    }
  }
  return { failures, omitted };
}
const picks = (input, numbers, booleans = []) => {
  const out = {};
  for (const key of numbers) {
    const value = input?.[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  for (const key of booleans) {
    if (typeof input?.[key] === "boolean") out[key] = input[key];
  }
  return out;
};
export function releaseDiagnostics({ unit, inventory, root, print, load }) {
  const output = {
    unit: failedUnits(unit, inventory, root),
    print: picks(print, ["total","approved","reopened","dbRows","p95Ms"]),
    load: picks(load, ["total","passed","p95Ms","coreP95Ms","p99Ms","maxMs","durationMs","scanCount","openDistinct","engageDistinct"], ["shortened","correctlyAttributed","exactOracle"]),
  };
  // Fixed status-code aggregate counts only; no per-user records.
  output.load.statuses = picks(load?.statuses, ["0","200","400","404","409","429","500","502","503","504"]);
  output.load.beacons = picks(load?.beacons, ["0","204","400","404","409","429","500","502","503","504"]);
  return output;
}
