import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";
import {
  buildSitesFromCsv, buildUnitsFromCsv, buildUnitsFromJson, chunkFeatures, chunkUnits, guessBoundaryCode, guessSiteMapping, guessUnitMapping,
  matchBoundaryCodes, mergeByCode, parseCoordinate, parseLevel, parseSiteType, planSites, readBoundaryFile, toApiUnitRows,
  type BoundaryFeature,
} from "./import-model";

const square = (x: number, y: number) => ({ type: "Polygon" as const, coordinates: [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y]]] });
const feature = (props: Record<string, unknown>, x = 47, y = -19): BoundaryFeature => ({ type: "Feature", properties: props, geometry: square(x, y) });

describe("units", () => {
  const table = parseCsv(
    [
      "P-Code;Nom;Niveau;Code parent;Variantes",
      "MG11;Analamanga;Région;;Antananarivo|Tana",
      "MG1101;Tana I;district;MG11;",
      "MG1102;Sans parent;district;;",
      ";;;;x",
      "MG11;Doublon;region;;",
      "X;Y;planète;;",
    ].join("\n"),
  );

  it("guesses the columns from usual header names", () => {
    expect(guessUnitMapping(table.headers)).toEqual({ code: 0, name: 1, level: 2, parentCode: 3, aliases: 4, iomCode: -1, dhis2OrgUnitId: -1 });
  });

  it("keeps valid rows and reports each problem with its source line", () => {
    const b = buildUnitsFromCsv(table, guessUnitMapping(table.headers), null);
    expect(b.rows).toEqual([
      { line: 2, level: "region", name: "Analamanga", nationalCode: "MG11", aliases: ["Antananarivo", "Tana"] },
      { line: 3, level: "district", name: "Tana I", nationalCode: "MG1101", parentCode: "MG11" },
    ]);
    expect(b.issues).toEqual([
      { line: 4, key: "parentMissing" },
      { line: 5, key: "nameMissing" },
      { line: 5, key: "levelMissing" },
      { line: 6, key: "duplicateCode", value: "MG11" },
      { line: 7, key: "levelInvalid", value: "planète" },
    ]);
    expect(b.rejected).toBe(4);
  });

  it("applies a fixed level when the file has no level column (one COD-AB table per level)", () => {
    const t = parseCsv("ADM2_PCODE,ADM2_EN,ADM1_PCODE\nMG1101,Tana I,MG11");
    const mapping = { ...guessUnitMapping(t.headers), code: 0, name: 1, parentCode: 2 };
    expect(mapping.level).toBe(-1);
    expect(buildUnitsFromCsv(t, mapping, "district").rows).toEqual([{ line: 2, level: "district", name: "Tana I", nationalCode: "MG1101", parentCode: "MG11" }]);
    expect(buildUnitsFromCsv(t, mapping, null).issues).toEqual([{ line: 2, key: "levelMissing" }]);
  });

  it("reads the JSON format of the API, as an object or a bare array", () => {
    const b = buildUnitsFromJson({ rows: [{ level: "commune", name: "A", nationalCode: "C1", parentCode: "D1", aliases: ["a", "b"] }, { name: "x" }] });
    expect(b.rows).toEqual([{ line: 1, level: "commune", name: "A", nationalCode: "C1", parentCode: "D1", aliases: ["a", "b"] }]);
    expect(b.issues).toEqual([{ line: 2, key: "levelMissing" }]);
    expect(buildUnitsFromJson([{ level: "region", name: "R" }]).rows).toHaveLength(1);
    expect(() => buildUnitsFromJson({ items: [] })).toThrow("jsonShape");
  });

  it("sends parents before children and leaves the source line out of the request", () => {
    const rows = [
      { line: 1, level: "commune" as const, name: "c" },
      { line: 2, level: "region" as const, name: "r" },
      { line: 3, level: "district" as const, name: "d" },
    ];
    expect(chunkUnits(rows, 2).map((c) => c.map((r) => r.level))).toEqual([["region", "district"], ["commune"]]);
    expect(toApiUnitRows(rows)[0]).toEqual({ level: "commune", name: "c" });
  });

  it("understands level words in French, English, Malagasy and COD-AB numbering", () => {
    expect(["Région", "ADM1", "1", "faritra"].map(parseLevel)).toEqual(["region", "region", "region", "region"]);
    expect(["District", "adm2", "distrika"].map(parseLevel)).toEqual(["district", "district", "district"]);
    expect(["commune", "ADM3", "kaominina"].map(parseLevel)).toEqual(["commune", "commune", "commune"]);
    expect(parseLevel("fokontany")).toBeNull();
  });
});

describe("boundaries", () => {
  const file = JSON.stringify({
    type: "FeatureCollection",
    features: [
      feature({ ADM1_PCODE: "MG11", ADM2_PCODE: "MG1101", ADM2_EN: "Tana I" }),
      feature({ ADM2_PCODE: "MG9999" }),
      feature({ ADM2_PCODE: "MG1101" }, 48, -18),
      { type: "Feature", properties: { ADM2_PCODE: "P" }, geometry: { type: "Point", coordinates: [1, 2] } },
      { type: "Feature", properties: { ADM2_PCODE: "N" }, geometry: null },
      feature({}),
    ],
  });

  it("keeps polygons, lists the skipped features and the properties", () => {
    const f = readBoundaryFile(file);
    expect(f.total).toBe(6);
    expect(f.features).toHaveLength(4);
    expect(f.skipped).toEqual([
      { index: 4, reason: "notPolygon" },
      { index: 5, reason: "noGeometry" },
    ]);
    expect(f.properties).toEqual(["ADM1_PCODE", "ADM2_PCODE", "ADM2_EN"]);
    expect(f.projected).toBe(false);
  });

  it("refuses what is not a FeatureCollection and detects projected coordinates", () => {
    expect(() => readBoundaryFile("{")).toThrow("notJson");
    expect(() => readBoundaryFile('{"type":"Feature"}')).toThrow("notCollection");
    expect(() => readBoundaryFile('{"type":"FeatureCollection","features":[]}')).toThrow("noFeatures");
    const laborde = JSON.stringify({ type: "FeatureCollection", features: [feature({ code: "A" }, 512000, 798000)] });
    expect(readBoundaryFile(laborde).projected).toBe(true);
  });

  it("picks the most specific COD-AB p-code and its level", () => {
    expect(guessBoundaryCode(["ADM0_PCODE", "ADM1_PCODE", "ADM2_PCODE", "ADM2_EN"])).toEqual({ property: "ADM2_PCODE", level: "district" });
    expect(guessBoundaryCode(["adm3_pcode", "adm1_pcode"])).toEqual({ property: "adm3_pcode", level: "commune" });
    expect(guessBoundaryCode(["name", "national_code"])).toEqual({ property: "national_code", level: null });
    expect(guessBoundaryCode([])).toEqual({ property: null, level: null });
  });

  it("compares the file codes with the reference", () => {
    const f = readBoundaryFile(file);
    expect(matchBoundaryCodes(f.features, "ADM2_PCODE", ["MG1101", "MG1102"])).toEqual({
      matched: ["MG1101"],
      unmatched: ["MG9999"],
      withoutCode: 1,
      duplicates: ["MG1101"],
      missing: ["MG1102"],
    });
  });

  it("joins the features of one code into a single MultiPolygon", () => {
    const f = readBoundaryFile(file);
    const merged = mergeByCode(f.features, "ADM2_PCODE");
    expect(merged).toHaveLength(3);
    expect(merged[0]?.geometry.type).toBe("MultiPolygon");
    expect(merged[0]?.geometry.coordinates).toHaveLength(2);
    expect(f.features[0]?.geometry.type).toBe("Polygon");
  });

  it("chunks by feature count and by size, a large feature going alone", () => {
    const fs = [feature({ a: 1 }), feature({ a: 2 }), feature({ a: 3 })];
    expect(chunkFeatures(fs, 2, 1e9).map((c) => c.length)).toEqual([2, 1]);
    expect(chunkFeatures(fs, 100, 10).map((c) => c.length)).toEqual([1, 1, 1]);
    expect(chunkFeatures([], 2, 10)).toEqual([]);
  });
});

describe("sites", () => {
  const table = parseCsv(
    [
      "code,name,type,lat,lon,commune code",
      'S1,Port,POE,"-15,7",46.3,MG1101',
      "s1,Doublon,,1,1,",
      "S2,Mauvais type,airport,1,1,",
      "S3,Sans coordonnées,,,,",
      "S4,Hors limites,,95,1,",
      "S5,Existant,Autre,-18.9,47.5,",
      "S6,Unité inconnue,,1,1,ZZ",
      "S7,Renommé,other,-18.9,47.5,",
    ].join("\n"),
  );
  const mapping = guessSiteMapping(table.headers);

  it("guesses the columns and validates each row", () => {
    expect(mapping).toEqual({ code: 0, name: 1, type: 2, latitude: 3, longitude: 4, unitCode: 5, iomCode: -1, dhis2OrgUnitId: -1 });
    const b = buildSitesFromCsv(table, mapping);
    expect(b.rows.map((r) => r.code)).toEqual(["S1", "S5", "S6", "S7"]);
    expect(b.rows[0]).toEqual({ line: 2, code: "S1", name: "Port", type: "point_of_entry", latitude: -15.7, longitude: 46.3, unitCode: "MG1101" });
    expect(b.issues).toEqual([
      { line: 3, key: "duplicateCode", value: "s1" },
      { line: 4, key: "typeInvalid", value: "airport" },
      { line: 5, key: "coordinatesMissing" },
      { line: 6, key: "coordinatesInvalid", value: "95 1" },
    ]);
  });

  it("plans creations, minimal updates, unchanged rows and unknown units", () => {
    const b = buildSitesFromCsv(table, mapping);
    const existing = [
      { id: "e5", code: "s5", name: "Existant", type: "other", latitude: -18.9, longitude: 47.5, unitId: null, iomCode: null, dhis2OrgUnitId: null },
      { id: "e7", code: "S7", name: "Ancien nom", type: "other", latitude: -18.9, longitude: 47.5, unitId: null, iomCode: null, dhis2OrgUnitId: null },
    ];
    const plan = planSites(b.rows, existing, [{ id: "u1", code: "MG1101" }]);
    expect(plan.map((p) => p.action)).toEqual(["create", "unchanged", "error", "update"]);
    expect(plan[0]).toMatchObject({ action: "create", unitId: "u1" });
    expect(plan[2]).toMatchObject({ issue: { line: 8, key: "unitUnknown", value: "ZZ" } });
    expect(plan[3]).toEqual(expect.objectContaining({ siteId: "e7", patch: { name: "Renommé" } }));
    expect(planSites(b.rows.slice(0, 1), [], [{ id: "u1", code: "MG1101" }, { id: "u2", code: "MG1101" }])[0]).toMatchObject({ action: "error", issue: { key: "unitAmbiguous" } });
  });

  it("parses decimal commas and site type labels", () => {
    expect(parseCoordinate("-18,91")).toBe(-18.91);
    expect(parseCoordinate("abc")).toBeNaN();
    expect(parseCoordinate("1e5")).toBeNaN();
    expect(parseSiteType("Point d'entrée")).toBe("point_of_entry");
    expect(parseSiteType("flow_monitoring_point")).toBe("flow_monitoring_point");
    expect(parseSiteType("")).toBe("other");
    expect(parseSiteType("aéroport")).toBeNull();
  });
});
