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
  /**
   * Opt-in: values of these org units are counted "ignored" with no conflict and a SUCCESS status (a value DHIS2 could
   * not store without saying why; audit AUD-09).
   */
  silentlyIgnoredOrgUnits: Set<string> | null = null;
  /** Opt-in: periods closed for data entry (expiry days passed, no lock exception): their values are conflicts. */
  lockedPeriods: Set<string> | null = null;
  /** Opt-in: org units assigned to the data set; any other org unit is a conflict (P-ON-08 seen from the import). */
  assignedOrgUnits: Set<string> | null = null;
  /**
   * Opt-in: HTTP status of an answer with conflicts. DHIS2 2.38+ answers 409 when the import fails; with 409 and nothing
   * applied the status is ERROR, otherwise WARNING. Default 200, the historical behaviour of this stand-in.
   */
  conflictHttpStatus: 200 | 409 = 200;
  /** Opt-in: answers every request with a redirect to the login page, as DHIS2 does for a refused session (AUD-14). */
  loginRedirect = false;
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
    if (this.loginRedirect) return new Response(null, { status: 302, headers: { location: `${url.origin}/dhis-web-commons/security/login.action` } });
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
        if (this.assignedOrgUnits && !this.assignedOrgUnits.has(dv.orgUnit)) {
          conflicts.push({ object: dv.orgUnit, value: "Organisation unit is not assigned to the data set" });
          count.ignored++;
          continue;
        }
        if (this.lockedPeriods?.has(dv.period)) {
          conflicts.push({ object: dv.period, value: "Period is locked for data entry" });
          count.ignored++;
          continue;
        }
        if (this.silentlyIgnoredOrgUnits?.has(dv.orgUnit)) {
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
      const applied = count.imported + count.updated + count.deleted;
      const http = conflicts.length ? this.conflictHttpStatus : 200;
      const status = this.statusOverride ?? (conflicts.length ? (http === 409 && applied === 0 ? "ERROR" : "WARNING") : "SUCCESS");
      return Response.json(
        { httpStatus: http === 409 ? "Conflict" : "OK", httpStatusCode: http, status: http === 409 ? "ERROR" : "OK", message: "Import done", response: { responseType: "ImportSummary", status, importCount: count, conflicts } },
        { status: http },
      );
    }
    return new Response("{}", { status: 404 });
  };
}
