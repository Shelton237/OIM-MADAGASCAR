/**
 * Independent read and clean-up channel to the DHIS2 LABORATORY (deploy/lab/dhis2), used by the "lab" level tests to
 * check what the platform's connector really wrote. It talks to DHIS2 with the laboratory admin account through plain
 * fetch, never through the code under test. Synthetic data only; refuses any host but the local laboratory.
 */

export interface LabEnv {
  url: string;
  admin: { username: string; password: string };
  service: { username: string; password: string };
}

/** Same factory account as deploy/lab/dhis2/seed/lib.mjs (public DHIS2 default of an empty database, not a secret). */
const FACTORY_ADMIN = { username: "admin", password: "district" };
export const LAB_SERVICE_USERNAME = "mdp-lab-import";
/** Codes of deploy/lab/dhis2/seed/metadata.json (identifiers are read from the laboratory, never hard-coded). */
export const LAB_CODES = { root: "MG", dataSet: "LAB_DS_FLOWS", lockedDataSet: "LAB_DS_LOCKED" } as const;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Laboratory settings, or null when DHIS2_LAB_URL is not set (the "lab" tests are then skipped). */
export function labEnv(env: NodeJS.ProcessEnv = process.env): LabEnv | null {
  const raw = env.DHIS2_LAB_URL;
  if (!raw) return null;
  const url = new URL(raw);
  const allowed = new Set((env.DHIS2_LAB_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (!LOOPBACK.has(url.hostname.toLowerCase()) && !allowed.has(url.hostname.toLowerCase())) {
    throw new Error(`DHIS2_LAB_URL ${url.origin} is not a local laboratory: the lab tests never talk to another instance`);
  }
  const service = env.DHIS2_LAB_SERVICE_PASSWORD;
  if (!service) throw new Error("DHIS2_LAB_SERVICE_PASSWORD is not set (deploy/lab/dhis2/.env, written by seed/init-env.mjs)");
  return {
    url: url.toString().replace(/\/+$/, ""),
    admin: { username: env.DHIS2_LAB_ADMIN_USER ?? FACTORY_ADMIN.username, password: env.DHIS2_LAB_ADMIN_PASSWORD ?? FACTORY_ADMIN.password },
    service: { username: LAB_SERVICE_USERNAME, password: service },
  };
}

export interface LabValue {
  dataElement: string;
  orgUnit: string;
  period: string;
  value: string;
  categoryOptionCombo?: string;
  attributeOptionCombo?: string;
}

export const valueKey = (v: Pick<LabValue, "dataElement" | "orgUnit" | "period">) => `${v.dataElement}|${v.orgUnit}|${v.period}`;

export class LabClient {
  constructor(readonly env: LabEnv) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T | null }> {
    const { username, password } = this.env.admin;
    const res = await fetch(`${this.env.url}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
    const text = await res.text();
    let json: T | null = null;
    try {
      json = text ? (JSON.parse(text) as T) : null;
    } catch {
      /* non JSON answer */
    }
    return { status: res.status, json };
  }

  private async get<T>(path: string): Promise<T> {
    const r = await this.call<T>("GET", path);
    if (r.status !== 200 || !r.json) {
      const detail = (r.json as { message?: string } | undefined)?.message ?? "";
      throw new Error(`laboratory GET ${path.split("?")[0]} answered ${r.status} ${detail}`.trim());
    }
    return r.json;
  }

  async version(): Promise<string> {
    return (await this.get<{ version: string }>("/api/system/info")).version;
  }

  /** code -> uid for the given organisation unit codes (missing codes are absent from the map). */
  async orgUnitsByCode(codes: string[]): Promise<Map<string, string>> {
    const r = await this.get<{ organisationUnits: { id: string; code: string }[] }>(`/api/organisationUnits?paging=false&fields=id,code&filter=code:in:[${codes.join(",")}]`);
    return new Map(r.organisationUnits.map((o) => [o.code, o.id]));
  }

  async dataElementsByCode(codes: string[]): Promise<Map<string, string>> {
    const r = await this.get<{ dataElements: { id: string; code: string }[] }>(`/api/dataElements?paging=false&fields=id,code&filter=code:in:[${codes.join(",")}]`);
    return new Map(r.dataElements.map((o) => [o.code, o.id]));
  }

  async dataSetByCode(code: string): Promise<string> {
    const r = await this.get<{ dataSets: { id: string }[] }>(`/api/dataSets?paging=false&fields=id&filter=code:eq:${code}`);
    if (!r.dataSets[0]) throw new Error(`laboratory data set ${code} not found: run deploy/lab/dhis2/seed/seed.mjs`);
    return r.dataSets[0].id;
  }

  /** Identifier of the "default" category option combo of this instance (read, never assumed). */
  async defaultCategoryOptionCombo(): Promise<string> {
    const r = await this.get<{ categoryOptionCombos: { id: string }[] }>("/api/categoryOptionCombos?paging=false&fields=id&filter=name:eq:default");
    if (!r.categoryOptionCombos[0]) throw new Error("default category option combo not found");
    return r.categoryOptionCombos[0].id;
  }

  async exists(type: "dataElements", uid: string): Promise<boolean> {
    const r = await this.call("GET", `/api/${type}/${uid}?fields=id`);
    return r.status === 200;
  }

  /** Values stored in DHIS2 for a data set and period under the root (deleted values excluded). */
  async readValues(dataSet: string, period: string, root: string): Promise<LabValue[]> {
    const qs = new URLSearchParams({ dataSet, period, orgUnit: root, children: "true" });
    const r = await this.get<{ dataValues?: LabValue[] }>(`/api/dataValueSets?${qs}`);
    return r.dataValues ?? [];
  }

  /** Deletes every value of the data sets between two dates (laboratory clean-up before a run). Returns the count. */
  async purge(dataSets: string[], root: string, startDate: string, endDate: string): Promise<number> {
    const qs = new URLSearchParams({ orgUnit: root, children: "true", startDate, endDate });
    for (const d of dataSets) qs.append("dataSet", d);
    const values = (await this.get<{ dataValues?: LabValue[] }>(`/api/dataValueSets?${qs}`)).dataValues ?? [];
    if (values.length === 0) return 0;
    const del = await this.call("POST", "/api/dataValueSets?importStrategy=DELETE&async=false", {
      dataValues: values.map(({ dataElement, period, orgUnit, categoryOptionCombo, attributeOptionCombo }) => ({ dataElement, period, orgUnit, categoryOptionCombo, attributeOptionCombo })),
    });
    if (del.status >= 300) throw new Error(`laboratory purge answered ${del.status}`);
    // Hard-delete the soft-deleted values: a re-import then counts as "imported", as on a fresh instance.
    await this.call("POST", "/api/maintenance?softDeletedDataValueRemoval=true");
    return values.length;
  }
}
