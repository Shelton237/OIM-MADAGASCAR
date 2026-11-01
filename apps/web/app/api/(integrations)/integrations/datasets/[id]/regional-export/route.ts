import { route } from "@mdp/db/http";
import { exportDatasetForRegionalReview } from "@mdp/db";
import { toXlsxTable, type XlsxCell } from "@mdp/integrations";
import { authed, download, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";

const HEADER = [
  "submission_id",
  "submitted_at",
  "event_at",
  "site_code",
  "site_name",
  "direction",
  "origin",
  "destination",
  "quality_flags",
  "completeness",
  "delay_hours",
  "duplicate_of",
  "comments",
  "open_threads",
] as const;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Hand-over of a batch in regional review to the external regional tool (ADR-0025, `regional.mode = "external"`): an Excel
 * file with the records of the Validation screen (no payload, no respondent identity). Access, mode, state and audit are
 * decided by `exportDatasetForRegionalReview` (@mdp/db); this handler only writes the file.
 */
export const GET = route<{ id: string }>(async (args) => {
  const { ctx } = await authed(args);
  const out = await exportDatasetForRegionalReview(args.db, ctx, idParam.parse(args.params.id));
  const rows: XlsxCell[][] = out.records.map((r) => [
    r.submissionId,
    iso(r.submittedAt),
    iso(r.eventAt),
    r.site?.code ?? null,
    r.site?.name ?? null,
    r.direction?.value ?? null,
    r.origin?.value ?? null,
    r.destination?.value ?? null,
    r.qualityFlags.join(" "),
    r.completeness,
    r.delayHours,
    r.duplicateOf,
    r.commentCount,
    r.openThreads,
  ]);
  const file = await toXlsxTable("records", [...HEADER], rows);
  return download(file, `${out.dataset.code}-regional-review.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
});
