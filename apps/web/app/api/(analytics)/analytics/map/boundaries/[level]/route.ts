import { z } from "zod";
import { ServiceError } from "@mdp/db";
import { json, requireSession, route } from "@mdp/db/http";
import { boundaryFeatures, MAP_LEVELS } from "@mdp/analytics";

export const dynamic = "force-dynamic";

const levelSchema = z.enum(MAP_LEVELS);

/** GeoJSON FeatureCollection of the imported polygons of one level (`region`, `district`, `commune`), simplified for display. */
export const GET = route<{ level: string }>(async ({ req, db, params }) => {
  const { user } = await requireSession(req, db);
  const level = levelSchema.safeParse(params.level);
  if (!level.success) throw new ServiceError("validation_failed", "level must be region, district or commune");
  return json(await boundaryFeatures(db, user.countryId, level.data));
});
