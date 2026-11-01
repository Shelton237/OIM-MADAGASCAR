import { describe, expect, it } from "vitest";
import { deriveSchema, diffSchemas } from "../src/derive";
import { buildSchemaIndex } from "../src/forms";
import { KoboClient, KoboError, parseRetryAfter } from "../src/kobo";
import { prepareForInbox } from "../src/inbox";
import { extractPlace, getValue, isExcludedKey, locationKey, minimiseForStorage, normaliseSubject, normaliseTime, parseTemporal, stripExcludedFields } from "../src/normalise";
import { bboxOf, pointInGeometry } from "../src/geo-resolve";
import { normaliseKey, similarity } from "../src/text";
import { decryptSecret, encryptSecret } from "../src/crypto";
import { extractKoboUuid, koboValidationStatus, submissionIdentity } from "../src/ingest";
import { isConnectorKoboError, isFormScopedKoboError } from "../src/catchup";
import { SURVEY_V1, SURVEY_V2, startMockKobo, addAsset, squareGeometry, submission } from "./helpers";

describe("schema derivation (R-KB-2)", () => {
  const schema = deriveSchema(SURVEY_V1);
  it("keeps questions, types, groups, repeats, labels per language and choices", () => {
    const byPath = new Map(schema.fields.map((f) => [f.path, f]));
    expect(byPath.get("lieu")?.kind).toBe("group");
    expect(byPath.get("lieu/region")).toMatchObject({ dataType: "select_one", choiceList: "regions", required: true, parentPath: "lieu" });
    expect(byPath.get("lieu/region")?.label).toEqual({ fr: "Région", en: "Region" });
    expect(byPath.get("menage")?.kind).toBe("repeat");
    expect(byPath.get("menage/age")).toMatchObject({ repeatPath: "menage", dataType: "integer" });
    expect(byPath.get("gps")?.dataType).toBe("geopoint");
    expect(schema.choices.filter((c) => c.listName === "regions")).toHaveLength(2);
  });
  it("describes the change between two versions", () => {
    const d = diffSchemas(schema, deriveSchema(SURVEY_V2));
    expect(d.added).toContain("ethnie");
    expect(d.removed).toEqual(expect.arrayContaining(["menage", "menage/age"]));
    expect(d.typeChanged).toEqual([{ path: "personnes", from: "integer", to: "text" }]);
  });
  it("understands the legacy 'select_one list' type string", () => {
    const s = deriveSchema({ survey: [{ type: "select_one sexes", name: "s" }], choices: [{ list_name: "sexes", name: "f", label: "F" }] });
    expect(s.fields[0]).toMatchObject({ type: "select_one", choiceList: "sexes" });
  });
});

describe("text helpers", () => {
  it("normalises accents, case and punctuation to one key", () => {
    expect(normaliseKey("Ambovombe-Androy")).toBe(normaliseKey("AMBOVOMBÉ  Androy"));
  });
  it("ranks near names higher than far ones", () => {
    expect(similarity("Ambovombe Androy", "Ambovombe")).toBeGreaterThan(similarity("Ambovombe Androy", "Toliara"));
    expect(similarity("a", "")).toBe(0);
  });
  it("encrypts secrets reversibly with random IVs", () => {
    const a = encryptSecret("my-token-1234");
    expect(a).not.toContain("my-token");
    expect(encryptSecret("my-token-1234")).not.toBe(a);
    expect(decryptSecret(a)).toBe("my-token-1234");
  });
});

describe("time normalisation (5.1)", () => {
  const submitted = new Date("2026-03-02T08:00:00Z");
  it("uses the configured field, converts to the local date", () => {
    const t = normaliseTime({ visit: "2026-03-01T23:30:00.000-05:00" }, { field: "visit", timezone: "Indian/Antananarivo" }, submitted);
    expect(t.at?.toISOString()).toBe("2026-03-02T04:30:00.000Z");
    expect(t.date).toBe("2026-03-02");
    expect(t.flags).toEqual([]);
  });
  it("keeps a date-only answer as that date and reads naive datetimes in the form zone", () => {
    expect(parseTemporal("2026-03-01", "Indian/Antananarivo")?.date).toBe("2026-03-01");
    expect(parseTemporal("2026-03-01T22:00:00", "Indian/Antananarivo")?.at.toISOString()).toBe("2026-03-01T19:00:00.000Z");
  });
  it("falls back and flags when the field is unusable", () => {
    const t = normaliseTime({ visit: "yesterday", end: "2026-03-01T10:00:00+03:00" }, { field: "visit", timezone: "Indian/Antananarivo" }, submitted);
    expect(t.flags).toEqual(expect.arrayContaining(["event_time_invalid", "event_time_fallback"]));
    const none = normaliseTime({}, undefined, submitted);
    expect(none.at).toEqual(submitted);
    expect(none.flags).toContain("event_time_from_submission");
  });
  it("flags implausible future dates without discarding them", () => {
    const t = normaliseTime({ end: "2031-01-01T00:00:00Z" }, undefined, submitted, new Date("2026-03-02T00:00:00Z"));
    expect(t.flags).toContain("event_time_future");
    expect(t.at).not.toBeNull();
  });
});

describe("place and subject extraction", () => {
  it("finds place labels through the schema labels of select questions", () => {
    const idx = buildSchemaIndex(deriveSchema(SURVEY_V1));
    const place = extractPlace(submission("a1"), undefined, idx.choiceLabels);
    expect(place.parts).toEqual({ region: "Analamanga", district: "Antananarivo Renivohitra", commune: "Ambohimanarina" });
    expect(locationKey(place)).toBe("analamanga>antananarivo renivohitra>ambohimanarina");
  });
  it("reads a geopoint string and falls back to _geolocation", () => {
    expect(extractPlace({ gps: "-18.9 47.5 0 5" }, undefined).point).toEqual({ latitude: -18.9, longitude: 47.5 });
    expect(extractPlace({ _geolocation: [-20, 46] }, undefined).point).toEqual({ latitude: -20, longitude: 46 });
    expect(extractPlace({ gps: "not a point" }, undefined).point).toBeNull();
  });
  it("normalises the subject to an aggregate with validated count", () => {
    const s = normaliseSubject({ personnes: "5", sexe: "f" }, { kind: "group", countField: "personnes", attributes: { sex: "sexe" } });
    expect(s).toMatchObject({ kind: "group", count: 5, attributes: { sex: "f" }, flags: [] });
    expect(normaliseSubject({ personnes: "-2" }, { kind: "group", countField: "personnes", attributes: {} }).flags).toContain("subject_count_invalid");
    expect(normaliseSubject({}, undefined).count).toBe(1);
  });
  it("extracts the KoBo uuid from _uuid or meta/instanceID", () => {
    expect(extractKoboUuid({ _uuid: "0b6e8f1e-6d0e-4d3e-9d5a-1f2e3d4c5b6a" })).toBe("0b6e8f1e-6d0e-4d3e-9d5a-1f2e3d4c5b6a");
    expect(extractKoboUuid({ "meta/instanceID": "uuid:0B6E8F1E-6D0E-4D3E-9D5A-1F2E3D4C5B6A" })).toBe("0b6e8f1e-6d0e-4d3e-9d5a-1f2e3d4c5b6a");
    expect(extractKoboUuid({ _uuid: "nope" })).toBeNull();
  });
});

describe("repeat groups (read only when configured)", () => {
  const payload = {
    "lieu/region": "x",
    menage: [{ "menage/age": 7, "menage/sexe": "f" }, { "menage/age": "40" }, { "menage/sexe": "m" }],
    "g/rep": [{ "g/rep/sub": [{ "g/rep/sub/x": 2 }, { "g/rep/sub/x": 3 }] }, { "g/rep/sub": [{ "g/rep/sub/x": "4" }] }],
    rel: [{ age: 30 }],
  };
  it("counts items, takes the first value, sums numeric values, including nested repeats", () => {
    expect(getValue(payload, "count(menage)")).toBe(3);
    expect(getValue(payload, "first(menage/sexe)")).toBe("f");
    expect(getValue(payload, "sum(menage/age)")).toBe(47);
    expect(getValue(payload, "count(g/rep/sub)")).toBe(3);
    expect(getValue(payload, "sum(g/rep/sub/x)")).toBe(9);
    expect(getValue(payload, "first(rel/age)")).toBe(30);
    expect(getValue({}, "count(menage)")).toBe(0);
    expect(getValue({}, "sum(menage/age)")).toBeUndefined();
  });
  it("never reads a repeat question implicitly", () => {
    expect(getValue(payload, "menage/age")).toBeUndefined();
    expect(getValue(payload, "age")).toBeUndefined();
  });
  it("feeds the subject count from a repeat", () => {
    expect(normaliseSubject(payload, { kind: "household", countField: "count(menage)", attributes: {} }).count).toBe(3);
    expect(normaliseSubject(payload, { kind: "household", countField: "sum(menage/age)", attributes: { firstSex: "first(menage/sexe)" } })).toMatchObject({ count: 47, attributes: { firstSex: "f" } });
  });
});

describe("personal data exclusion (R-NF-15)", () => {
  it("matches full paths and path endings, never a mere suffix of a name", () => {
    expect(isExcludedKey("nom", ["nom"])).toBe(true);
    expect(isExcludedKey("identite/nom", ["nom"])).toBe(true);
    expect(isExcludedKey("prenom", ["nom"])).toBe(false);
    expect(isExcludedKey("menage/chef/telephone", ["chef/telephone"])).toBe(true);
  });
  it("strips groups, repeat items and the attachments of excluded questions, without touching the input", () => {
    const p = {
      _uuid: "u", nom: "A", "contact/telephone": "1", "contact/ville": "T",
      menage: [{ "menage/prenom": "B", "menage/age": 3 }],
      _attachments: [{ filename: "id.jpg", question_xpath: "photo_id" }, { filename: "site.jpg", question_xpath: "photo_site" }],
    };
    const out = stripExcludedFields(p, ["nom", "contact/telephone", "prenom", "photo_id"]);
    expect(out).toEqual({ _uuid: "u", "contact/ville": "T", menage: [{ "menage/age": 3 }], _attachments: [{ filename: "site.jpg", question_xpath: "photo_site" }] });
    expect(p.nom).toBe("A");
    expect(stripExcludedFields(p, [])).toBe(p);
  });
  it("minimises for storage with one rule shared by the inbox, the ingestion and the reprocessing, keeping the KoBo system keys", () => {
    const p = { _uuid: "u", _id: 7, "meta/instanceID": "uuid:u", _submission_time: "2026-03-01T08:00:00", nom: "A", gps: "-18.123456 47.654321", personnes: 2 };
    const cfg = { excludeFields: ["nom", "instanceID", "_uuid"], geopointPrecision: 2, place: { geopointField: "gps" } };
    const once = minimiseForStorage(p, cfg);
    expect(once).toEqual({ _uuid: "u", _id: 7, "meta/instanceID": "uuid:u", _submission_time: "2026-03-01T08:00:00", gps: "-18.12 47.65", personnes: 2 });
    // Idempotent: the inbox copy run through the ingestion again changes nothing.
    expect(minimiseForStorage(once, cfg)).toEqual(once);
    expect(minimiseForStorage(p, {})).toBe(p);
    expect(minimiseForStorage(p, null)).toBe(p);
  });
  it("prepares a webhook body for the inbox: exclusion when the form is mapped, flag otherwise", () => {
    const p = { _uuid: "u", nom: "A", personnes: 2 };
    expect(prepareForInbox(p, null)).toEqual({ payload: p, rawPersonalDataPossible: true, formId: null });
    expect(prepareForInbox(p, { id: "f1", projectId: null, normalisation: { excludeFields: ["nom"] } })).toEqual({ payload: p, rawPersonalDataPossible: true, formId: "f1" });
    expect(prepareForInbox(p, { id: "f1", projectId: "p1", normalisation: { excludeFields: ["nom"] } })).toEqual({ payload: { _uuid: "u", personnes: 2 }, rawPersonalDataPossible: false, formId: "f1" });
  });
});

describe("KoBo submission identity and error scope", () => {
  it("reads the root, the replaced revision, the record id and the validation status", () => {
    const root = "0b6e8f1e-6d0e-4d3e-9d5a-1f2e3d4c5b6a";
    const id = submissionIdentity({ _id: 42, "meta/rootUuid": `uuid:${root.toUpperCase()}`, "meta/deprecatedID": `uuid:${root}`, _validation_status: { uid: "validation_status_on_hold" }, _last_edited: "2026-03-05T10:00:00" }, "11111111-2222-4333-8444-555555555555");
    expect(id).toMatchObject({ koboId: 42, rootUuid: root, deprecatedUuid: root, validationStatus: "validation_status_on_hold" });
    expect(id.lastEditedAt?.toISOString()).toBe("2026-03-05T10:00:00.000Z");
    expect(submissionIdentity({}, "11111111-2222-4333-8444-555555555555")).toMatchObject({ koboId: null, rootUuid: "11111111-2222-4333-8444-555555555555", deprecatedUuid: null });
    expect(koboValidationStatus({ _validation_status: {} })).toBeNull();
  });
  it("keeps 403 and 404 on one form, and only 401 / outages at the connector level", () => {
    expect(isFormScopedKoboError(new KoboError("not_found", "x", 404))).toBe(true);
    expect(isFormScopedKoboError(new KoboError("unauthorized", "x", 403))).toBe(true);
    expect(isConnectorKoboError(new KoboError("unauthorized", "x", 403))).toBe(false);
    expect(isConnectorKoboError(new KoboError("unauthorized", "x", 401))).toBe(true);
    expect(isConnectorKoboError(new KoboError("server_error", "x", 502))).toBe(true);
    expect(isConnectorKoboError(new Error("x"))).toBe(false);
  });
});

describe("point in polygon", () => {
  const square = squareGeometry(47, -19, 48, -18);
  it("handles polygons, holes and multipolygons", () => {
    expect(pointInGeometry(47.5, -18.5, square)).toBe(true);
    expect(pointInGeometry(46.5, -18.5, square)).toBe(false);
    const holed = { type: "Polygon", coordinates: [...square.coordinates, [[47.4, -18.6], [47.6, -18.6], [47.6, -18.4], [47.4, -18.4], [47.4, -18.6]]] };
    expect(pointInGeometry(47.5, -18.5, holed)).toBe(false);
    expect(pointInGeometry(47.1, -18.1, holed)).toBe(true);
    expect(pointInGeometry(10.5, 10.5, { type: "MultiPolygon", coordinates: [square.coordinates, squareGeometry(10, 10, 11, 11).coordinates] })).toBe(true);
    expect(bboxOf(square)).toEqual([47, -19, 48, -18]);
  });
});

describe("KoBo client against the simulated server (R-KB-1, R-KB-8)", () => {
  it("lists assets, reads schema, pages submissions with the token in the header only", async () => {
    const kobo = await startMockKobo();
    try {
      addAsset(kobo, "aQ1");
      for (let i = 0; i < 5; i++) kobo.submissions.get("aQ1")!.push(submission("aQ1"));
      const client = kobo.client();
      expect((await client.listAssets()).map((a) => a.uid)).toEqual(["aQ1"]);
      expect((await client.getAsset("aQ1")).content?.survey?.length).toBeGreaterThan(5);
      const sizes: number[] = [];
      for await (const page of client.submissionPages("aQ1")) sizes.push(page.length);
      expect(sizes).toEqual([2, 2, 1]);
      expect(kobo.requests.every((r) => r.auth === `Token ${kobo.token}` && !r.path.includes(kobo.token))).toBe(true);
    } finally {
      await kobo.close();
    }
  });
  it("maps failures to typed errors", async () => {
    const kobo = await startMockKobo();
    try {
      const bad = new KoboClient({ baseUrl: kobo.url, token: "wrong-token" });
      await expect(bad.testConnection()).rejects.toMatchObject({ code: "unauthorized", retriable: false });
      kobo.failWith = 503;
      await expect(kobo.client().listAssets()).rejects.toMatchObject({ code: "server_error", retriable: true });
      expect(() => new KoboClient({ baseUrl: "not a url", token: "x" })).toThrow(KoboError);
      const down = new KoboClient({ baseUrl: "http://127.0.0.1:9", token: "x", timeoutMs: 500 });
      await expect(down.testConnection()).rejects.toMatchObject({ code: "network", retriable: true });
    } finally {
      await kobo.close();
    }
  });
  it("never follows a redirect and never calls a private address (ADR-0022)", async () => {
    const inits: RequestInit[] = [];
    const redirecting = (async (_u: unknown, init?: RequestInit) => {
      inits.push(init ?? {});
      return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } });
    }) as typeof fetch;
    const c = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: redirecting });
    const err = await c.testConnection().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "refused", retriable: false });
    expect((err as Error).message).not.toContain("secret-token");
    expect(inits[0]?.redirect).toBe("manual");
    expect(isConnectorKoboError(err)).toBe(true);
    let called = false;
    const internal = new KoboClient({ baseUrl: "https://10.20.30.40", token: "secret-token", fetch: (async () => {
      called = true;
      return Response.json({});
    }) as typeof fetch });
    await expect(internal.testConnection()).rejects.toMatchObject({ code: "refused" });
    expect(called).toBe(false);
  });
  it("tells a refused token (401) from a form the token may not read (403)", async () => {
    const stub = (status: number, detail = "You do not have permission to perform this action.") =>
      (async () => new Response(JSON.stringify({ detail }), { status })) as unknown as typeof fetch;
    const c401 = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: stub(401) });
    await expect(c401.getAsset("aQ1")).rejects.toMatchObject({ code: "unauthorized", status: 401, retriable: false });
    const c403 = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: stub(403) });
    await expect(c403.getAsset("aQ1")).rejects.toMatchObject({ code: "forbidden", status: 403, retriable: false });
    // DRF may answer 403 to a bad token: still a token-level refusal.
    const badToken = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: stub(403, "Invalid token.") });
    await expect(badToken.getAsset("aQ1")).rejects.toMatchObject({ code: "unauthorized", status: 403 });
  });
  it("honours a bounded Retry-After on 429 and 503, at most twice per request", async () => {
    expect(parseRetryAfter("7")).toBe(7000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    const queue = (statuses: { status: number; retryAfter?: string }[]) => {
      let calls = 0;
      const fetchStub = (async () => {
        const next = statuses[Math.min(calls++, statuses.length - 1)]!;
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (next.retryAfter !== undefined) headers["retry-after"] = next.retryAfter;
        return new Response(JSON.stringify({ results: [{ uid: "aQ1", name: "x" }], next: null }), { status: next.status, headers });
      }) as unknown as typeof fetch;
      return { fetchStub, calls: () => calls };
    };
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);

    const twice = queue([{ status: 429, retryAfter: "1" }, { status: 503, retryAfter: "2" }, { status: 200 }]);
    const ok = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: twice.fetchStub, sleep });
    expect((await ok.listAssets()).map((a) => a.uid)).toEqual(["aQ1"]);
    expect(waits).toEqual([1000, 2000]);
    expect(twice.calls()).toBe(3);

    waits.length = 0;
    const always = queue([{ status: 429, retryAfter: "0" }]);
    const limited = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: always.fetchStub, sleep });
    await expect(limited.listAssets()).rejects.toMatchObject({ code: "rate_limited", retriable: true });
    expect(always.calls()).toBe(3);

    waits.length = 0;
    const tooLong = queue([{ status: 503, retryAfter: "3600" }]);
    const far = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: tooLong.fetchStub, sleep });
    await expect(far.listAssets()).rejects.toMatchObject({ code: "server_error", retryAfterMs: 3_600_000 });
    expect(waits).toEqual([]);
    expect(tooLong.calls()).toBe(1);

    const noHeader = queue([{ status: 503 }]);
    const fast = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: noHeader.fetchStub, sleep });
    await expect(fast.listAssets()).rejects.toMatchObject({ code: "server_error" });
    expect(noHeader.calls()).toBe(1);

    const interactive = queue([{ status: 429, retryAfter: "1" }, { status: 200 }]);
    const test = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: interactive.fetchStub, sleep });
    await expect(test.testConnection()).rejects.toMatchObject({ code: "rate_limited" });
    expect(interactive.calls()).toBe(1);
  });
  it("refuses pagination links to another server", async () => {
    const other = await startMockKobo();
    const fetchStub = (async () =>
      new Response(JSON.stringify({ results: [], next: `${other.url}/api/v2/assets/?x=1` }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    try {
      const client = new KoboClient({ baseUrl: "https://kobo.example.test", token: "secret-token", fetch: fetchStub });
      await expect(client.listAssets()).rejects.toMatchObject({ code: "bad_response" });
    } finally {
      await other.close();
    }
  });
});
