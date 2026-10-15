import { ServiceError } from "@mdp/db";
import { json, readBodyLimited, route } from "@mdp/db/http";
import { importXlsform, logIngestion } from "@mdp/ingestion";
import { XLSFORM_MAX_BYTES } from "@mdp/shared";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/**
 * multipart/form-data: `file` (the XLSForm .xlsx), optional `applyPreset` ("false" to only propose the configuration).
 * Creates or versions a form from the file before the KoBo account exists (ADR-0023). Administrator only; audited by
 * the service. Answers `201` when the form was created, `200` when a version was added to an existing form.
 */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  // The body is read with a byte cap before multipart parsing: a missing or false Content-Length cannot make the
  // server buffer more than the limit (plus room for the multipart envelope).
  const form = await (await readBodyLimited(req, XLSFORM_MAX_BYTES + 64 * 1024)).formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ServiceError("validation_failed", 'Field "file" is required');
  if (file.size > XLSFORM_MAX_BYTES) throw new ServiceError("validation_failed", "File too large", { maxBytes: XLSFORM_MAX_BYTES });
  if (!/\.xlsx$/i.test(file.name)) throw new ServiceError("validation_failed", "An XLSForm is an .xlsx workbook");
  const applyPreset = form.get("applyPreset") !== "false";
  const result = await importXlsform(db, ctx, { file: Buffer.from(await file.arrayBuffer()), fileName: file.name, applyPreset });
  await logIngestion(db, {
    countryId: ctx.actor.countryId, formId: result.form.id, source: "schema_sync", result: "success",
    details: { kind: "xlsform_import", idString: result.idString, versionNumber: result.version.number, created: result.version.created, preset: result.preset?.key ?? null },
  });
  return json(result, { status: result.form.created ? 201 : 200 });
});
