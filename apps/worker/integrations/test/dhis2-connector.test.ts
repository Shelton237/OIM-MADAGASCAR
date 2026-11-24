import { describe, expect, it } from "vitest";
import { aggregateResults, dhis2ConfigSchema, dhis2Connector, splitValues } from "../src/export/connectors/dhis2";
import type { SendResult } from "../src/export/connectors/types";

/** Pure parts of the DHIS2 connector: configuration rules and the split of large sends (no database, no network). */

const base = { baseUrl: "https://dhis2.example.test", username: "svc" };

describe("DHIS2 target configuration", () => {
  it("accepts only the CREATE_AND_UPDATE import strategy (audit AUD-10)", () => {
    expect(dhis2ConfigSchema.parse(base).importStrategy).toBe("CREATE_AND_UPDATE");
    expect(dhis2ConfigSchema.safeParse({ ...base, importStrategy: "CREATE_AND_UPDATE" }).success).toBe(true);
    for (const strategy of ["CREATE", "UPDATE", "DELETE", "REPLACE"]) {
      const r = dhis2ConfigSchema.safeParse({ ...base, importStrategy: strategy });
      expect(r.success, strategy).toBe(false);
      expect(r.error!.issues[0]!.path).toEqual(["importStrategy"]);
    }
  });

  it("splits sends above 5 000 values by default, configurable per target", () => {
    expect(dhis2ConfigSchema.parse(base).maxValuesPerRequest).toBe(5000);
    expect(dhis2ConfigSchema.parse({ ...base, maxValuesPerRequest: 1000 }).maxValuesPerRequest).toBe(1000);
    expect(dhis2ConfigSchema.safeParse({ ...base, maxValuesPerRequest: 0 }).success).toBe(false);
    expect(dhis2ConfigSchema.safeParse({ ...base, maxValuesPerRequest: 50_001 }).success).toBe(false);
  });

  it("does not delete remotely unless chosen (audit AUD-01) and checks the data set identifier (AUD-05)", () => {
    expect(dhis2ConfigSchema.parse(base).retractRemoved).toBe(false);
    expect(dhis2ConfigSchema.parse({ ...base, retractRemoved: true }).retractRemoved).toBe(true);
    expect(dhis2ConfigSchema.safeParse({ ...base, dataSet: "BfMAe6Itzgt" }).success).toBe(true);
    expect(dhis2ConfigSchema.safeParse({ ...base, dataSet: "pBOMPrpg1QX1" }).success).toBe(false);
    expect(dhis2ConfigSchema.safeParse({ ...base, dataSet: "1BOMPrpg1QX" }).success).toBe(false);
  });
});

describe("DHIS2 authentication settings (audit AUD-13)", () => {
  it("requires a user name with basic authentication only", () => {
    expect(dhis2ConfigSchema.safeParse({ baseUrl: base.baseUrl }).success).toBe(false);
    expect(dhis2ConfigSchema.safeParse({ baseUrl: base.baseUrl, authType: "basic", username: "" }).success).toBe(false);
    expect(dhis2ConfigSchema.safeParse({ baseUrl: base.baseUrl, authType: "token" }).success).toBe(true);
    expect(dhis2ConfigSchema.safeParse(base).success).toBe(true);
  });
});

describe("split DHIS2 sends (audit AUD-10)", () => {
  const ok = (n: number, counts: Partial<NonNullable<SendResult["counts"]>> = {}): SendResult => {
    const c = { imported: n, updated: 0, ignored: 0, deleted: 0, ...counts };
    return { ok: true, retryable: false, counts: c, conflicts: 0, summary: { httpStatus: 200, status: "SUCCESS", counts: c, conflicts: [] } };
  };

  it("cuts the values into consecutive requests of at most the threshold", () => {
    expect(splitValues([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(splitValues([1, 2], 5)).toEqual([[1, 2]]);
    expect(splitValues([], 5)).toEqual([]);
  });

  it("adds up the counts and succeeds only when every request succeeded", () => {
    const r = aggregateResults([ok(2), ok(1, { imported: 0, updated: 1 })], [2, 1]);
    expect(r).toMatchObject({ ok: true, retryable: false, counts: { imported: 2, updated: 1, ignored: 0, deleted: 0 }, conflicts: 0 });
    expect((r.summary as { expected: number; requests: unknown[] }).expected).toBe(3);
    expect((r.summary as { requests: unknown[] }).requests).toHaveLength(2);
  });

  it("keeps the conflicts of every request and names the failing one", () => {
    const conflicted: SendResult = {
      ok: false,
      retryable: false,
      counts: { imported: 1, updated: 0, ignored: 1, deleted: 0 },
      conflicts: 1,
      error: "1 conflict(s) reported by DHIS2",
      summary: { httpStatus: 409, status: "WARNING", conflicts: [{ object: "OUunknown01", value: "Organisation unit not found" }] },
    };
    const r = aggregateResults([ok(2), conflicted, ok(2)], [2, 2, 2]);
    expect(r).toMatchObject({ ok: false, retryable: false, conflicts: 1, counts: { imported: 5, ignored: 1 } });
    expect(r.error).toBe("Request 2 of 3: 1 conflict(s) reported by DHIS2");
    expect((r.summary as { conflicts: unknown[]; status: string })).toMatchObject({ status: "WARNING", conflicts: [{ object: "OUunknown01" }] });
  });

  it("is retryable as a whole when a request was interrupted, and says how many were not sent", () => {
    const down: SendResult = { ok: false, retryable: true, summary: null, error: "Network error: TimeoutError" };
    const r = aggregateResults([ok(2), down], [2, 2, 2]);
    expect(r).toMatchObject({ ok: false, retryable: true, counts: { imported: 2 } });
    expect(r.error).toBe("Request 2 of 3: Network error: TimeoutError (1 request(s) not sent)");
  });
});

describe("DHIS2 data set scoping (audit AUD-08)", () => {
  it("names the data set in the JSON body, as the DHIS2 format documents it", async () => {
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status: "OK", response: { status: "SUCCESS", importCount: { imported: 1, updated: 0, ignored: 0, deleted: 0 } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as never;
    const config = dhis2ConfigSchema.parse({ baseUrl: "https://dhis2.example.test", authType: "token", dataSet: "BfMAe6Itzgt" });
    const payload = { dataValues: [{ dataElement: "DEarrivals1", orgUnit: "OUanalam001", period: "202603", value: "12" }] };
    await dhis2Connector.send(payload, { config, secret: "synthetic-token", fetch: fetchStub, dryRun: false });
    expect(bodies[0]).toMatchObject({ dataSet: "BfMAe6Itzgt", dataValues: payload.dataValues });
    expect(urls[0]).toContain("dataSet=BfMAe6Itzgt");
  });
});
