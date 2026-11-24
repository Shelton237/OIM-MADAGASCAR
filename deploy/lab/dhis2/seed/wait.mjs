// Waits until the DHIS2 laboratory answers GET /api/system/info with the admin account (first start: database
// migrations take several minutes).
//
//   node deploy/lab/dhis2/seed/wait.mjs            # DHIS2_LAB_WAIT_SECONDS, default 900
//
// Exit code 0 when ready (prints the version), 1 on timeout.

import { call, labSettings } from "./lib.mjs";

const lab = labSettings();
const limit = Number(process.env.DHIS2_LAB_WAIT_SECONDS ?? 900);
const started = Date.now();
let last = "no answer yet";

while ((Date.now() - started) / 1000 < limit) {
  try {
    const res = await call(lab.baseUrl, lab.admin, "GET", "/api/system/info", undefined, { timeoutMs: 10_000 });
    if (res.status === 200 && res.json?.version) {
      console.log(`DHIS2 laboratory ready after ${Math.round((Date.now() - started) / 1000)} s: version ${res.json.version}`);
      process.exit(0);
    }
    last = `HTTP ${res.status}`;
  } catch (err) {
    last = err.name === "TimeoutError" ? "timeout" : (err.cause?.code ?? err.message);
  }
  await new Promise((r) => setTimeout(r, 10_000));
  console.log(`waiting for ${lab.baseUrl} (${Math.round((Date.now() - started) / 1000)} s, last: ${last})`);
}
console.error(`DHIS2 laboratory not ready after ${limit} s (last: ${last})`);
process.exit(1);
