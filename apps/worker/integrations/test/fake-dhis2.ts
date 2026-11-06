/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON bodies of the stand-in */
/**
 * In-memory DHIS2 stand-in (no real instance is assumed, question Q11). Implements the two endpoints the connector
 * uses, with DHIS2 semantics: data values are keyed by (dataElement, orgUnit, period, categoryOptionCombo,
 * attributeOptionCombo); re-sending a key updates it, an identical value is "ignored"; unknown org units are conflicts.
 */
export class FakeDhis2 {
  values = new Map<string, string>();
  requests: { url: string; method: string; auth: string | null; body: any }[] = [];
  knownOrgUnits: Set<string> | null = null;
  /** Number of upcoming requests answered with this status before behaving normally. */
  failNext: { status: number; times: number } | null = null;
  networkDown = false;
  /** Replaces the import status of the next answers (e.g. "UNKNOWN" to test the strict reading, audit DH-01). */
  statusOverride: string | null = null;
  /** Drops this many values from the next import counts (an answer that does not account for every value). */
  uncounted = 0;
  validCredential = "Basic " + Buffer.from("svc:pw-synthetic-0001").toString("base64");

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? "GET").toUpperCase();
    const auth = new Headers(init.headers).get("authorization");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    this.requests.push({ url: input, method, auth, body });
    if (this.networkDown) throw new TypeError("fetch failed");
    if (this.failNext && this.failNext.times > 0) {
      this.failNext.times--;
      return new Response("{}", { status: this.failNext.status });
    }
    if (auth !== this.validCredential) return new Response("{}", { status: 401 });
    if (url.pathname === "/api/system/info") return Response.json({ version: "2.41.1" });
    if (url.pathname === "/api/dataValueSets" && method === "POST") {
      const dry = url.searchParams.get("dryRun") === "true";
      const strategy = url.searchParams.get("importStrategy");
      const count = { imported: 0, updated: 0, ignored: 0, deleted: 0 };
      const conflicts: { object: string; value: string }[] = [];
      for (const dv of body.dataValues as Record<string, any>[]) {
        if (this.knownOrgUnits && !this.knownOrgUnits.has(dv.orgUnit)) {
          conflicts.push({ object: dv.orgUnit, value: "Organisation unit not found" });
          count.ignored++;
          continue;
        }
        const key = [dv.dataElement, dv.orgUnit, dv.period, dv.categoryOptionCombo ?? "", dv.attributeOptionCombo ?? ""].join("|");
        if (strategy === "DELETE") {
          if (this.values.has(key)) {
            count.deleted++;
            if (!dry) this.values.delete(key);
          } else count.ignored++;
          continue;
        }
        const prev = this.values.get(key);
        if (prev === undefined) count.imported++;
        else if (prev !== dv.value) count.updated++;
        else count.ignored++;
        if (!dry) this.values.set(key, dv.value);
      }
      for (const bucket of ["imported", "updated", "ignored"] as const) {
        const take = Math.min(count[bucket], this.uncounted);
        count[bucket] -= take;
        this.uncounted -= take;
      }
      const status = this.statusOverride ?? (conflicts.length ? "WARNING" : "SUCCESS");
      return Response.json({ httpStatus: "OK", httpStatusCode: 200, status, message: "Import done", response: { responseType: "ImportSummary", status, importCount: count, conflicts } });
    }
    return new Response("{}", { status: 404 });
  };
}
