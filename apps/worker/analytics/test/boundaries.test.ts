import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@mdp/db";
import { boundaryFeatures, boundaryMeta } from "../src/boundaries";
import { closeDb, describeDb, openDb } from "./helpers";

/** A square ring with many points on each side, so that the simplification has something to remove. */
function square(x: number, y: number, size: number, steps = 50): number[][][] {
  const ring: number[][] = [];
  for (let i = 0; i < steps; i++) ring.push([x + (size * i) / steps, y + 0.0000123]);
  for (let i = 0; i < steps; i++) ring.push([x + size, y + (size * i) / steps]);
  for (let i = 0; i < steps; i++) ring.push([x + size - (size * i) / steps, y + size]);
  for (let i = 0; i < steps; i++) ring.push([x, y + size - (size * i) / steps]);
  ring.push(ring[0]!);
  return [ring];
}

describeDb("map boundaries from the reference data (R-GEO-4, R-MP-1)", () => {
  let db: Db;
  let countryId: string;
  let emptyCountryId: string;

  beforeAll(async () => {
    db = openDb();
    const ins = async (code: string, name: string) =>
      ((await db.execute(sql`INSERT INTO countries (code, name) VALUES (${code}, ${name}) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`)).rows[0] as { id: string }).id;
    countryId = await ins("XB", "Boundary test country");
    emptyCountryId = await ins("XE", "Country without polygons");
    await db.execute(sql`DELETE FROM admin_units WHERE country_id IN (${countryId}::uuid, ${emptyCountryId}::uuid)`);
    await db.execute(sql`DELETE FROM boundary_sets WHERE country_id IN (${countryId}::uuid, ${emptyCountryId}::uuid)`);
    const set = (
      await db.execute(sql`INSERT INTO boundary_sets (country_id, name, source, vintage, licence, is_current)
        VALUES (${countryId}::uuid, 'Admin 2', 'National statistics office (test)', '2024', 'CC BY-IGO', true) RETURNING id`)
    ).rows[0] as { id: string };
    const region = (
      await db.execute(sql`INSERT INTO admin_units (country_id, level, name, name_key, national_code, boundary_set_id, geometry)
        VALUES (${countryId}::uuid, 'region', 'Region A', 'region a', 'XB-R1', ${set.id}::uuid,
                ${JSON.stringify({ type: "Polygon", coordinates: square(46, -16, 2) })}::jsonb) RETURNING id`)
    ).rows[0] as { id: string };
    await db.execute(sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, iom_code, boundary_set_id, geometry) VALUES
      (${countryId}::uuid, 'district', ${region.id}::uuid, 'District One', 'district one', 'XB-D1', NULL, ${set.id}::uuid,
       ${JSON.stringify({ type: "Polygon", coordinates: square(46, -16, 1) })}::jsonb),
      (${countryId}::uuid, 'district', ${region.id}::uuid, 'District Two', 'district two', NULL, 'IOM-D2', ${set.id}::uuid,
       ${JSON.stringify({ type: "MultiPolygon", coordinates: [square(47, -16, 1)] })}::jsonb),
      (${countryId}::uuid, 'district', ${region.id}::uuid, 'District without polygon', 'district without polygon', 'XB-D3', NULL, ${set.id}::uuid, NULL)`);
    await db.execute(sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, status, boundary_set_id, geometry)
      VALUES (${countryId}::uuid, 'district', ${region.id}::uuid, 'Retired district', 'retired district', 'XB-D9', 'retired', ${set.id}::uuid,
              ${JSON.stringify({ type: "Polygon", coordinates: square(48, -16, 1) })}::jsonb)`);
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("describes the current boundary set and the levels that have polygons", async () => {
    expect(await boundaryMeta(db, countryId)).toMatchObject({
      provisional: false,
      name: "Admin 2",
      source: "National statistics office (test)",
      vintage: "2024",
      licence: "CC BY-IGO",
      levels: ["region", "district"],
    });
    expect(await boundaryMeta(db, emptyCountryId)).toBeNull();
  });

  it("serves active polygons with the analytics code, the parent code, a simplified geometry", async () => {
    const fc = await boundaryFeatures(db, countryId, "district");
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features.map((f) => f.properties)).toEqual([
      { code: "IOM-D2", name: "District Two", level: "district", parentCode: "XB-R1" },
      { code: "XB-D1", name: "District One", level: "district", parentCode: "XB-R1" },
    ]);
    // PostGIS stores every unit as a MultiPolygon; without PostGIS the imported GeoJSON is served as is.
    const g = fc.features[1]!.geometry;
    const ring = g.type === "MultiPolygon" ? (g.coordinates as number[][][][])[0]![0]! : (g.coordinates as number[][][])[0]!;
    expect(ring.length).toBeLessThan(50); // 201 points before simplification
    const fiveDecimals = (v: number) => Math.abs(v * 1e5 - Math.round(v * 1e5)) < 1e-6;
    expect(ring.every(([x, y]) => fiveDecimals(x!) && fiveDecimals(y!))).toBe(true);
    expect(fc.features[0]!.geometry.type).toBe("MultiPolygon");
    expect((await boundaryFeatures(db, countryId, "region")).features.map((f) => f.properties.parentCode)).toEqual([undefined]);
    expect((await boundaryFeatures(db, countryId, "commune")).features).toEqual([]);
  });
});
