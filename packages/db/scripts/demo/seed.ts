/**
 * Database side of the demonstration seed: creates, refreshes or removes the synthetic demonstration project.
 * Works on a single connection and one transaction. Idempotent: running it again converges to the same state.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import { feFilterSetSchema, feWidgetSchema, type FeWidget } from "@mdp/shared";
import { deriveSchema } from "../../../../apps/worker/ingestion/src/derive";
import {
  buildDemoData,
  dayIso,
  demoAlerts,
  demoUuid,
  expectedFigures,
  lotState,
  MAHAJANGA_I,
  normaliseKey,
  observedAtMs,
  PLACES,
  ROUND_END,
  ROUND_START,
  SITE_SPECS,
  submittedAtMs,
  UNRESOLVED_LABELS,
  WEEKS,
  DAYS,
  type DemoRecord,
  type FormKind,
} from "./dataset";
import {
  ALL_STATES,
  DEMO_DESCRIPTION,
  DEMO_PROJECT_CODE,
  DEMO_PROJECT_NAME,
  demoDashboard,
  FORM_KEYS,
  FORM_NAMES,
  formContent,
  formNormalisation,
  indicatorSpecs,
  RECIPIENTS,
  sitePages,
  surveySettings,
  thresholdSpecs,
} from "./config";

type Log = (message: string) => void;

interface Tracking {
  unitIds: string[];
  siteIds: string[];
  formIds: string[];
  quarantineIds: string[];
  /** Fingerprint of the generated records: a different data set replaces the stored submissions. */
  dataHash?: string;
}
const TRACKING_KEY = "demo_seed";
const emptyTracking = (): Tracking => ({ unitIds: [], siteIds: [], formIds: [], quarantineIds: [] });

const TYPE_TO_DB: Record<FeWidget["type"], string> = {
  keyFigure: "kpi",
  timeSeries: "timeseries",
  bar: "bar",
  stackedBar: "stacked_bar",
  donut: "donut",
  gauge: "gauge",
  table: "table",
  text: "text",
  map: "map",
};

export interface SeedSummary {
  projectId: string;
  records: number;
  lots: number;
  indicators: number;
  expected: ReturnType<typeof expectedFigures>;
  insertedSubmissions: boolean;
}

async function transaction<T>(client: pg.Client, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const out = await fn();
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

async function loadTracking(client: pg.Client, countryId: string): Promise<Tracking> {
  const r = await client.query<{ value: Partial<Tracking> }>("SELECT value FROM settings WHERE country_id = $1 AND key = $2", [countryId, TRACKING_KEY]);
  return { ...emptyTracking(), ...(r.rows[0]?.value ?? {}) };
}

async function saveTracking(client: pg.Client, countryId: string, t: Tracking): Promise<void> {
  await client.query(
    `INSERT INTO settings (country_id, key, value) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (country_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [countryId, TRACKING_KEY, JSON.stringify(t)],
  );
}

async function countryOf(client: pg.Client): Promise<string> {
  const r = await client.query<{ id: string }>("SELECT id FROM countries WHERE code = 'MG'");
  const id = r.rows[0]?.id;
  if (!id) throw new Error("Run db:migrate first (country MG is missing)");
  return id;
}

async function audit(client: pg.Client, countryId: string, action: string, entityId: string | null, next: unknown): Promise<void> {
  // No project_id on purpose: the audit log is append-only and a reference would block the removal of the project.
  await client.query(
    `INSERT INTO audit_events (country_id, action, entity_type, entity_id, new_value) VALUES ($1, $2, 'project', $3, $4::jsonb)`,
    [countryId, action, entityId, JSON.stringify(next)],
  );
}

// ------------------------------------------------------------------------------------------------ seed

export async function seedDemo(client: pg.Client, log: Log = () => undefined): Promise<SeedSummary> {
  const data = buildDemoData();
  const expected = expectedFigures(data);
  const countryId = await countryOf(client);
  const composition = demoDashboard();
  // The composition is validated with the contract schemas before anything is written.
  const filters = feFilterSetSchema.parse(composition.filters);
  const widgets = composition.widgets.map((w) => feWidgetSchema.parse(w));

  return transaction(client, async () => {
    const tracking = await loadTracking(client, countryId);
    const track = (list: string[], id: string) => {
      if (!list.includes(id)) list.push(id);
    };

    // ---- project
    const settings = {
      demo: true,
      synthetic: true,
      demoNotice: "Données entièrement fictives (jeu de démonstration).",
      analytics: { minCellSize: 5, evaluateAlerts: false, sitePages: sitePages(), survey: surveySettings(), defaultDashboard: { filters, widgets } },
    };
    const p = await client.query<{ id: string }>(
      `INSERT INTO projects (country_id, code, name, description, status, settings) VALUES ($1, $2, $3, $4, 'active', $5::jsonb)
       ON CONFLICT (country_id, code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, status = 'active',
         settings = projects.settings || EXCLUDED.settings, updated_at = now()
       RETURNING id`,
      [countryId, DEMO_PROJECT_CODE, DEMO_PROJECT_NAME, DEMO_DESCRIPTION, JSON.stringify(settings)],
    );
    const projectId = (p.rows[0] as { id: string }).id;
    log(`project ${DEMO_PROJECT_CODE} ${projectId}`);

    // ---- administrative units (regions first), reusing any unit that already exists
    const unitId = new Map<string, string>();
    for (const level of ["region", "district"] as const) {
      for (const pl of PLACES.filter((x) => x.level === level)) {
        const found = await client.query<{ id: string }>(
          `SELECT id FROM admin_units WHERE country_id = $1 AND level = $2 AND (national_code = $3 OR name_key = $4) ORDER BY (national_code = $3) DESC LIMIT 1`,
          [countryId, level, pl.code, normaliseKey(pl.name)],
        );
        let id = found.rows[0]?.id;
        if (!id) {
          const parent = pl.parent ? (unitId.get(pl.parent) ?? null) : null;
          const ins = await client.query<{ id: string }>(
            `INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, status) VALUES ($1, $2, $3, $4, $5, $6, 'active') RETURNING id`,
            [countryId, level, parent, pl.name, normaliseKey(pl.name), pl.code],
          );
          id = (ins.rows[0] as { id: string }).id;
          track(tracking.unitIds, id);
        }
        unitId.set(pl.code, id);
      }
    }
    log(`administrative units ${unitId.size} (${tracking.unitIds.length} created by the demo)`);

    // ---- monitoring sites
    const siteId = new Map<string, string>();
    for (const s of SITE_SPECS) {
      const found = await client.query<{ id: string }>("SELECT id FROM sites WHERE country_id = $1 AND code = $2", [countryId, s.code]);
      let id = found.rows[0]?.id;
      if (!id) {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO sites (country_id, code, name, name_key, type, latitude, longitude, unit_id, unit_assignment, active)
           VALUES ($1, $2, $3, $4, 'flow_monitoring_point', $5, $6, $7, 'manual', true) RETURNING id`,
          [countryId, s.code, s.name, normaliseKey(s.name), s.lat, s.lon, unitId.get(MAHAJANGA_I.code)],
        );
        id = (ins.rows[0] as { id: string }).id;
        track(tracking.siteIds, id);
      }
      siteId.set(s.code, id);
    }

    // ---- forms and their schema (left unmapped on purpose: a mapped form would be synchronised with KoBo)
    const formId = new Map<FormKind, string>();
    const versionId = new Map<FormKind, string>();
    for (const kind of Object.keys(FORM_KEYS) as FormKind[]) {
      const found = await client.query<{ id: string }>("SELECT id FROM forms WHERE country_id = $1 AND asset_uid = $2", [countryId, FORM_KEYS[kind]]);
      let id = found.rows[0]?.id;
      if (!id) {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO forms (country_id, asset_uid, xform_id_string, name, kobo_status, normalisation) VALUES ($1, $2, $2, $3, 'draft', $4::jsonb) RETURNING id`,
          [countryId, FORM_KEYS[kind], FORM_NAMES[kind], JSON.stringify(formNormalisation(kind))],
        );
        id = (ins.rows[0] as { id: string }).id;
        track(tracking.formIds, id);
      }
      formId.set(kind, id);
      const v = await client.query<{ id: string }>("SELECT id FROM form_versions WHERE form_id = $1 AND kobo_version_id = 'vDEMO1'", [id]);
      let vid = v.rows[0]?.id;
      if (!vid) {
        const content = formContent(kind);
        const schema = deriveSchema(content as Parameters<typeof deriveSchema>[0]);
        const hasActive = (await client.query("SELECT 1 FROM form_versions WHERE form_id = $1 AND status = 'active'", [id])).rowCount;
        const number = await client.query<{ n: number }>("SELECT COALESCE(max(version_number), 0) + 1 AS n FROM form_versions WHERE form_id = $1", [id]);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO form_versions (form_id, version_number, kobo_version_id, content, content_hash, field_count, status, deployed_at)
           VALUES ($1, $2, 'vDEMO1', $3::jsonb, $4, $5, $6, now()) RETURNING id`,
          [id, number.rows[0]?.n ?? 1, JSON.stringify(content), createHash("sha256").update(JSON.stringify(content)).digest("hex"), schema.fields.length, hasActive ? "archived" : "active"],
        );
        vid = (ins.rows[0] as { id: string }).id;
        for (const f of schema.fields) {
          await client.query(
            `INSERT INTO form_fields (form_version_id, path, name, kind, type, data_type, label, required, choice_list, parent_path, repeat_path, position)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
            [vid, f.path, f.name, f.kind, f.type, f.dataType, JSON.stringify(f.label), f.required, f.choiceList, f.parentPath, f.repeatPath, f.position],
          );
        }
        for (const c of schema.choices) {
          await client.query(`INSERT INTO form_choices (form_version_id, list_name, name, label, position) VALUES ($1, $2, $3, $4::jsonb, $5)`, [vid, c.listName, c.name, JSON.stringify(c.label), c.position]);
        }
        if (!hasActive) await client.query("UPDATE forms SET current_version_id = $1 WHERE id = $2", [vid, id]);
      }
      versionId.set(kind, vid);
    }

    // ---- unresolved place labels (location quarantine)
    for (const u of UNRESOLVED_LABELS) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO location_quarantine (country_id, location_key, label, project_ids, form_ids, occurrences, status, reason)
         VALUES ($1, $2, $3, $4::uuid[], $5::uuid[], $6, 'open', 'no_match') ON CONFLICT (country_id, location_key) DO NOTHING RETURNING id`,
        [countryId, normaliseKey(u.label), u.label, [projectId], [formId.get("fms")], u.count],
      );
      if (ins.rows[0]) track(tracking.quarantineIds, ins.rows[0].id);
    }

    // ---- submissions (only when the stored volume differs from the expected one)
    for (let m = 2; m <= 6; m++) await client.query("SELECT mdp_ensure_submission_partition($1::date)", [`2026-0${m}-01`]);
    const existing = Number((await client.query<{ n: string }>("SELECT count(*) AS n FROM submissions WHERE project_id = $1", [projectId])).rows[0]?.n ?? 0);
    let inserted = false;
    const dataHash = createHash("sha1")
      .update(data.records.map((r) => JSON.stringify([r.form, r.siteCode, r.day, r.hour, r.minute, r.placeCode, r.flags, r.payload])).join("\n"))
      .digest("hex");
    if (existing !== data.records.length || tracking.dataHash !== dataHash) {
      await purgeSubmissions(client, projectId);
      await insertSubmissions(client, { countryId, projectId, records: data.records, siteId, unitId, formId, versionId });
      inserted = true;
      tracking.dataHash = dataHash;
      log(`submissions ${data.records.length} inserted`);
    } else {
      log(`submissions ${existing} already present`);
    }

    // ---- "last submission" of each point: its latest record is dated a few minutes ago, so that the page reads like a live collection
    // (run at every seed; only the observation instant moves, the day of the record and therefore every aggregate stay as they are).
    const latest = new Map<string, DemoRecord>();
    for (const r of data.records) {
      if (r.form !== "fmr" || !r.siteCode) continue;
      const cur = latest.get(r.siteCode);
      if (!cur || observedAtMs(r) >= observedAtMs(cur)) latest.set(r.siteCode, r);
    }
    await client.query("UPDATE submissions SET event_at = now() - interval '6 minutes' WHERE project_id = $1 AND id = ANY($2::uuid[])", [
      projectId,
      [...latest.values()].map((r) => demoUuid("sub", r.seq)),
    ]);

    // ---- lots (datasets), one per week; a state already changed by a user is kept
    const lotIds: string[] = [];
    for (let w = 0; w < WEEKS; w++) {
      const startDay = w * 7;
      const endDay = Math.min(startDay + 6, DAYS - 1);
      const state = lotState(w);
      const age = { published: 45, validated: 10, under_review: 3, provisional: 1 }[state];
      const changedAt = new Date(observedAtMs({ day: endDay, hour: 12, minute: 0 }) + age * 86_400_000).toISOString();
      const code = `LOT-MPX-R1-S${String(w + 1).padStart(2, "0")}`;
      const n = data.records.filter((r) => Math.floor(r.day / 7) === w).length;
      const r = await client.query<{ id: string }>(
        `INSERT INTO datasets (country_id, project_id, code, name, period_label, period_start, period_end, state, state_changed_at, note, last_action, last_action_at)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9::timestamptz, $10, $11, $9::timestamptz)
         ON CONFLICT (project_id, code) DO UPDATE SET name = EXCLUDED.name, period_label = EXCLUDED.period_label, period_start = EXCLUDED.period_start,
           period_end = EXCLUDED.period_end, note = EXCLUDED.note, updated_at = now()
         RETURNING id`,
        [
          countryId,
          projectId,
          code,
          `Lot Round 1 - semaine ${w + 1} (démo)`,
          `Semaine du ${dayIso(startDay)}`,
          dayIso(startDay),
          dayIso(endDay),
          state,
          changedAt,
          `Lot synthétique de démonstration : ${n} enregistrements fictifs.`,
          state === "provisional" ? null : `workflow.${state}`,
        ],
      );
      lotIds.push((r.rows[0] as { id: string }).id);
    }
    await linkLots(client, lotIds, data.records);

    // ---- indicators
    const indicatorId = new Map<string, string>();
    for (const spec of indicatorSpecs()) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO indicators (country_id, project_id, code, name, description, unit, form_key, kind, definition, classification, display, drilldown_fields, status, rebuild_pending)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::text[], 'active', true)
         ON CONFLICT (project_id, code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, unit = EXCLUDED.unit, form_key = EXCLUDED.form_key,
           kind = EXCLUDED.kind, classification = EXCLUDED.classification, display = EXCLUDED.display, drilldown_fields = EXCLUDED.drilldown_fields, status = 'active',
           version = CASE WHEN indicators.definition IS DISTINCT FROM EXCLUDED.definition OR indicators.form_key IS DISTINCT FROM EXCLUDED.form_key THEN indicators.version + 1 ELSE indicators.version END,
           definition = EXCLUDED.definition, rebuild_pending = true, updated_at = now()
         RETURNING id`,
        [
          countryId,
          projectId,
          spec.code,
          JSON.stringify(spec.name),
          spec.description ? JSON.stringify(spec.description) : null,
          spec.unit ? JSON.stringify(spec.unit) : null,
          spec.formKey,
          spec.definition.kind,
          JSON.stringify(spec.definition),
          JSON.stringify(spec.classification ?? { method: "quantile", classes: 6 }),
          JSON.stringify(spec.display),
          spec.drilldownFields ?? [],
        ],
      );
      indicatorId.set(spec.code, (r.rows[0] as { id: string }).id);
    }

    // ---- thresholds and the two open alerts of the capture
    const alerts = demoAlerts(data.series);
    const limit = alerts.find((a) => a.rule === "absolute")?.limit ?? 250;
    const thresholdId: string[] = [];
    for (const t of thresholdSpecs(limit)) {
      const found = await client.query<{ id: string }>("SELECT id FROM thresholds WHERE project_id = $1 AND name = $2", [projectId, t.name]);
      const base = [indicatorId.get(t.indicator), JSON.stringify(t.rule), t.targetLevel, t.severity, t.minRepeatMinutes, JSON.stringify(RECIPIENTS), ALL_STATES];
      if (found.rows[0]) {
        await client.query(
          `UPDATE thresholds SET indicator_id = $1, rule = $2::jsonb, target_level = $3, severity = $4, min_repeat_minutes = $5, recipients = $6::jsonb, states = $7::text[], updated_at = now() WHERE id = $8`,
          [...base, found.rows[0].id],
        );
        thresholdId.push(found.rows[0].id);
      } else {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO thresholds (country_id, project_id, name, indicator_id, rule, target_level, severity, min_repeat_minutes, recipients, states)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10::text[]) RETURNING id`,
          [countryId, projectId, t.name, ...base],
        );
        thresholdId.push((ins.rows[0] as { id: string }).id);
      }
    }
    const alertThreshold = { relative: thresholdId[0] as string, absolute: thresholdId[2] as string };
    for (const a of alerts) {
      const tid = alertThreshold[a.rule];
      const sid = siteId.get(a.siteCode) as string;
      const has = await client.query("SELECT 1 FROM alerts WHERE threshold_id = $1 AND site_id = $2", [tid, sid]);
      if (has.rowCount) continue;
      const raisedAt = new Date(observedAtMs({ day: a.rule === "relative" ? a.signalDay + 1 : a.signalDay, hour: a.rule === "relative" ? 7 : 18, minute: 0 })).toISOString();
      const ins = await client.query<{ id: string }>(
        `INSERT INTO alerts (country_id, project_id, threshold_id, indicator_id, severity, status, unit_level, unit_id, site_id, target_name, rule_type, value, baseline, change_pct,
           window_start, window_end, raised_at, last_evaluated_at, last_notified_at)
         VALUES ($1, $2, $3, $4, $5, 'open', 'site', NULL, $6, $7, $8, $9, $10, $11, $12::date, $13::date, $14::timestamptz, $14::timestamptz, $14::timestamptz) RETURNING id`,
        [countryId, projectId, tid, indicatorId.get("entries"), a.severity, sid, a.siteName, a.rule, a.value, a.baseline, a.changePct, dayIso(a.windowStartDay), dayIso(a.windowEndDay), raisedAt],
      );
      const id = (ins.rows[0] as { id: string }).id;
      await client.query(`INSERT INTO alert_events (alert_id, type, at, data) VALUES ($1, 'raised', $2::timestamptz, $3::jsonb), ($1, 'notified', $2::timestamptz, '{"recipients":1}'::jsonb)`, [
        id,
        raisedAt,
        JSON.stringify({ value: a.value, baseline: a.baseline, changePct: a.changePct, demo: true }),
      ]);
    }

    // ---- default dashboard (replaced: re-running the seed restores the demonstration composition)
    await client.query("DELETE FROM dashboards WHERE project_id = $1 AND is_default", [projectId]);
    const d = await client.query<{ id: string }>(
      `INSERT INTO dashboards (country_id, project_id, name, description, owner_id, shared, is_default, global_filters)
       VALUES ($1, $2, 'Tableau de bord', 'Tableau de bord par défaut du projet de démonstration (données fictives).', NULL, true, true, $3::jsonb) RETURNING id`,
      [countryId, projectId, JSON.stringify(filters)],
    );
    const dashboardId = (d.rows[0] as { id: string }).id;
    let order = 0;
    for (const w of widgets) {
      const ref = w.indicatorId;
      const id = ref ? indicatorId.get(ref) : null;
      if (ref && !id) throw new Error(`Dashboard widget "${w.title}" names an unknown indicator: ${ref}`);
      const config = { groupBy: w.groupBy, groupField: w.groupField, step: w.step, layout: w.layout, options: w.options };
      await client.query(
        `INSERT INTO dashboard_widgets (dashboard_id, type, title, indicator_id, config, filters, sort_order) VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6::jsonb, $7)`,
        [dashboardId, TYPE_TO_DB[w.type], JSON.stringify(w.title), id ?? null, JSON.stringify(config), JSON.stringify(w.filters), order++],
      );
    }

    await saveTracking(client, countryId, tracking);
    await audit(client, countryId, "demo.seed", projectId, { code: DEMO_PROJECT_CODE, records: data.records.length, synthetic: true, round: { start: ROUND_START, end: ROUND_END } });
    return { projectId, records: data.records.length, lots: lotIds.length, indicators: indicatorId.size, expected, insertedSubmissions: inserted };
  });
}

async function purgeSubmissions(client: pg.Client, projectId: string): Promise<void> {
  await client.query("DELETE FROM dataset_submissions WHERE dataset_id IN (SELECT id FROM datasets WHERE project_id = $1)", [projectId]);
  await client.query("DELETE FROM submission_keys WHERE id IN (SELECT id FROM submissions WHERE project_id = $1)", [projectId]);
  await client.query("DELETE FROM submissions WHERE project_id = $1", [projectId]);
}

const CHUNK = 2000;

async function insertSubmissions(
  client: pg.Client,
  c: {
    countryId: string;
    projectId: string;
    records: DemoRecord[];
    siteId: Map<string, string>;
    unitId: Map<string, string>;
    formId: Map<FormKind, string>;
    versionId: Map<FormKind, string>;
  },
): Promise<void> {
  for (let i = 0; i < c.records.length; i += CHUNK) {
    const part = c.records.slice(i, i + CHUNK);
    const ids = part.map((r) => demoUuid("sub", r.seq));
    const kobo = part.map((r) => demoUuid("kobo", r.seq));
    const submitted = part.map((r) => new Date(submittedAtMs(r)).toISOString());
    await client.query(
      `INSERT INTO submission_keys (id, kobo_uuid, submitted_at) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::timestamptz[]) ON CONFLICT DO NOTHING`,
      [ids, kobo, submitted],
    );
    const payloads = part.map((r) => JSON.stringify(r.payload));
    await client.query(
      `INSERT INTO submissions (id, kobo_uuid, kobo_id, country_id, project_id, form_id, form_version_id, kobo_version, submitted_at, collected_by, received_via, payload, payload_sha256,
         normalisation_status, quality_flags, event_at, event_date, location_status, location_key, location_label, unit_id, unit_level, site_id, subject_kind, subject_count, subject,
         ingested_at, normalised_at)
       SELECT t.id, t.kobo_uuid, t.kobo_id, $1::uuid, $2::uuid, t.form_id, t.version_id, 'vDEMO1', t.submitted_at, 'demo-enumerator', 'manual', t.payload::jsonb, t.sha,
         'ok', string_to_array(t.flags, ','), t.event_at, t.event_date, t.loc_status, t.loc_key, t.loc_label, t.unit_id, t.unit_level, t.site_id, 'individual', 1, '{"demo":true}'::jsonb,
         t.submitted_at, t.submitted_at
       FROM unnest($3::uuid[], $4::uuid[], $5::bigint[], $6::uuid[], $7::uuid[], $8::timestamptz[], $9::text[], $10::text[], $11::text[], $12::timestamptz[], $13::date[],
                   $14::text[], $15::text[], $16::text[], $17::uuid[], $18::text[], $19::uuid[])
         AS t(id, kobo_uuid, kobo_id, form_id, version_id, submitted_at, payload, sha, flags, event_at, event_date, loc_status, loc_key, loc_label, unit_id, unit_level, site_id)
       ON CONFLICT DO NOTHING`,
      [
        c.countryId,
        c.projectId,
        ids,
        kobo,
        part.map((r) => 100000 + r.seq),
        part.map((r) => c.formId.get(r.form)),
        part.map((r) => c.versionId.get(r.form)),
        submitted,
        payloads,
        payloads.map((p) => createHash("sha256").update(p).digest("hex")),
        part.map((r) => r.flags.join(",")),
        part.map((r) => new Date(observedAtMs(r)).toISOString()),
        part.map((r) => dayIso(r.day)),
        part.map((r) => r.locationStatus),
        part.map((r) => (r.locationStatus === "quarantined" ? normaliseKey(r.locationLabel ?? "") : null)),
        part.map((r) => r.locationLabel),
        part.map((r) => (r.placeCode ? (c.unitId.get(r.placeCode) ?? null) : null)),
        part.map((r) => (r.placeCode ? (PLACES.find((p) => p.code === r.placeCode)?.level ?? null) : null)),
        part.map((r) => (r.siteCode ? (c.siteId.get(r.siteCode) ?? null) : null)),
      ],
    );
  }
}

async function linkLots(client: pg.Client, lotIds: string[], records: DemoRecord[]): Promise<void> {
  for (let w = 0; w < lotIds.length; w++) {
    const ids = records.filter((r) => Math.floor(r.day / 7) === w).map((r) => demoUuid("sub", r.seq));
    for (let i = 0; i < ids.length; i += CHUNK) {
      await client.query(
        `INSERT INTO dataset_submissions (dataset_id, submission_id) SELECT $1::uuid, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [lotIds[w], ids.slice(i, i + CHUNK)],
      );
    }
  }
}

// ------------------------------------------------------------------------------------------------ reset

export interface ResetSummary {
  found: boolean;
  removedProject: boolean;
  archivedProject: boolean;
  units: number;
  sites: number;
  forms: number;
}

/** Runs `fn` with the delete guards of a reference table lifted (only for rows created by the demonstration). */
async function withoutTrigger<T>(client: pg.Client, table: string, trigger: string, fn: () => Promise<T>): Promise<T> {
  await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  try {
    return await fn();
  } finally {
    await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
  }
}

/**
 * Removes the demonstration project and everything the seed created (submissions, lots, indicators, aggregates, alerts,
 * dashboards, forms, sites and administrative units). Other data is never touched: units, sites and forms that existed
 * before the seed are not tracked and therefore kept.
 */
export async function resetDemo(client: pg.Client, log: Log = () => undefined): Promise<ResetSummary> {
  const countryId = await countryOf(client);
  return transaction(client, async () => {
    const tracking = await loadTracking(client, countryId);
    const out: ResetSummary = { found: false, removedProject: false, archivedProject: false, units: 0, sites: 0, forms: 0 };
    const p = await client.query<{ id: string }>("SELECT id FROM projects WHERE country_id = $1 AND code = $2", [countryId, DEMO_PROJECT_CODE]);
    const projectId = p.rows[0]?.id;
    if (projectId) {
      out.found = true;
      await withoutTrigger(client, "comments", "comments_immutable", () => client.query("DELETE FROM comments WHERE project_id = $1", [projectId]));
      await purgeSubmissions(client, projectId);
      await client.query("DELETE FROM datasets WHERE project_id = $1", [projectId]);
      await client.query("SAVEPOINT drop_project");
      try {
        await client.query("DELETE FROM projects WHERE id = $1", [projectId]);
        out.removedProject = true;
      } catch (err) {
        if ((err as { code?: string }).code !== "23503") throw err;
        // The append-only audit log references the project (e.g. dashboard edits): keep the empty shell archived under another code.
        await client.query("ROLLBACK TO SAVEPOINT drop_project");
        await client.query("UPDATE projects SET status = 'archived', code = $2, name = $3, updated_at = now() WHERE id = $1", [
          projectId,
          `${DEMO_PROJECT_CODE}-removed-${Date.now()}`,
          `${DEMO_PROJECT_NAME} - retiré`,
        ]);
        await client.query("DELETE FROM indicators WHERE project_id = $1", [projectId]);
        await client.query("DELETE FROM dashboards WHERE project_id = $1", [projectId]);
        out.archivedProject = true;
      }
      log(out.removedProject ? "project removed" : "project archived (the audit log still references it)");
    }

    if (tracking.quarantineIds.length) {
      await withoutTrigger(client, "location_quarantine", "location_quarantine_no_delete", () =>
        client.query("DELETE FROM location_quarantine WHERE id = ANY($1::uuid[])", [tracking.quarantineIds]),
      );
    }
    if (tracking.formIds.length) {
      await client.query("UPDATE forms SET current_version_id = NULL WHERE id = ANY($1::uuid[])", [tracking.formIds]);
      await client.query("DELETE FROM form_choices WHERE form_version_id IN (SELECT id FROM form_versions WHERE form_id = ANY($1::uuid[]))", [tracking.formIds]);
      await client.query("DELETE FROM form_fields WHERE form_version_id IN (SELECT id FROM form_versions WHERE form_id = ANY($1::uuid[]))", [tracking.formIds]);
      await withoutTrigger(client, "form_versions", "form_versions_protect", () => client.query("DELETE FROM form_versions WHERE form_id = ANY($1::uuid[])", [tracking.formIds]));
      await withoutTrigger(client, "forms", "forms_no_delete", async () => {
        out.forms = (await client.query("DELETE FROM forms WHERE id = ANY($1::uuid[])", [tracking.formIds])).rowCount ?? 0;
      });
    }
    if (tracking.siteIds.length) {
      await withoutTrigger(client, "sites", "sites_no_delete", async () => {
        out.sites = (await client.query("DELETE FROM sites WHERE id = ANY($1::uuid[])", [tracking.siteIds])).rowCount ?? 0;
      });
    }
    if (tracking.unitIds.length) {
      await withoutTrigger(client, "admin_units", "admin_units_no_delete", async () => {
        // Districts first (they reference their region).
        const districts = (await client.query("DELETE FROM admin_units WHERE id = ANY($1::uuid[]) AND level = 'district'", [tracking.unitIds])).rowCount ?? 0;
        out.units = districts + ((await client.query("DELETE FROM admin_units WHERE id = ANY($1::uuid[])", [tracking.unitIds])).rowCount ?? 0);
      });
    }
    await client.query("DELETE FROM settings WHERE country_id = $1 AND key = $2", [countryId, TRACKING_KEY]);
    await audit(client, countryId, "demo.reset", projectId ?? null, { code: DEMO_PROJECT_CODE, units: out.units, sites: out.sites, forms: out.forms });
    return out;
  });
}
