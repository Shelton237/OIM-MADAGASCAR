// Shared helpers of the DHIS2 laboratory scripts (no dependency, Node >= 22).
//
// The laboratory is a disposable DHIS2 instance filled with SYNTHETIC metadata only. These helpers refuse any host
// that is not the local laboratory, so that a script can never write to a national or partner instance by mistake.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SEED_DIR = dirname(fileURLToPath(import.meta.url));
export const LAB_DIR = dirname(SEED_DIR);
export const METADATA_FILE = join(SEED_DIR, "metadata.json");

/** DHIS2 factory account of an empty database (public default, not a secret). Override with the variables below. */
export const FACTORY_ADMIN = { username: "admin", password: "district" };
export const SERVICE_USERNAME = "mdp-lab-import";
const SERVICE_PASSWORD_PLACEHOLDER = "__SERVICE_PASSWORD__";

const UID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * FICTITIOUS DHIS2 identifier (11 characters, first one a letter, as DHIS2 requires), derived from a stable key so that
 * the metadata file is reproducible. "L" (laboratory) + 10 characters taken from SHA-256("mdp-lab:" + key). These
 * identifiers exist nowhere else: they say nothing about the identifiers of the national instance.
 */
export function labUid(key) {
  const digest = createHash("sha256").update(`mdp-lab:${key}`).digest();
  let out = "L";
  for (let i = 0; out.length < 11; i++) out += UID_ALPHABET[digest[i] % UID_ALPHABET.length];
  return out;
}

export const UID_PATTERN = /^[A-Za-z][A-Za-z0-9]{10}$/;

/** Random laboratory password satisfying the DHIS2 policy (8+ characters, upper, lower, digit, special). */
export function generatePassword() {
  return `Lab-${randomBytes(18).toString("base64url")}-7aZ!`;
}

/** Minimal KEY=VALUE reader for deploy/lab/dhis2/.env (ignored by git). Existing environment variables win. */
export function loadLabEnvFile(file = join(LAB_DIR, ".env")) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Throws unless the URL points to the local laboratory: loopback, or a host explicitly listed in DHIS2_LAB_ALLOWED_HOSTS
 * (for a laboratory on a private test machine). A national instance must never be listed there.
 */
export function assertLabUrl(raw, env = process.env) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`DHIS2_LAB_URL is not a valid URL: ${raw}`);
  }
  if (url.username || url.password) throw new Error("DHIS2_LAB_URL must not embed credentials");
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`Unsupported scheme ${url.protocol}`);
  const allowed = new Set(
    (env.DHIS2_LAB_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const host = url.hostname.toLowerCase();
  if (!LOOPBACK.has(host) && !allowed.has(host)) {
    throw new Error(`Refusing ${url.origin}: the laboratory scripts only talk to a local laboratory (loopback or DHIS2_LAB_ALLOWED_HOSTS)`);
  }
  return url;
}

/** Laboratory settings from the environment, then deploy/lab/dhis2/.env, then defaults. */
export function labSettings(env = process.env) {
  const file = loadLabEnvFile();
  const get = (k) => env[k] ?? file[k];
  const baseUrl = assertLabUrl(get("DHIS2_LAB_URL") ?? "http://127.0.0.1:8080").toString().replace(/\/+$/, "");
  return {
    baseUrl,
    admin: { username: get("DHIS2_LAB_ADMIN_USER") ?? FACTORY_ADMIN.username, password: get("DHIS2_LAB_ADMIN_PASSWORD") ?? FACTORY_ADMIN.password },
    service: { username: SERVICE_USERNAME, password: get("DHIS2_LAB_SERVICE_PASSWORD") ?? null },
  };
}

/** JSON call with basic authentication. Never logs the credentials nor the request body. */
export async function call(baseUrl, account, method, path, body, { timeoutMs = 120_000, contentType = "application/json" } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      accept: "application/json",
      ...(body !== undefined ? { "content-type": contentType } : {}),
      authorization: `Basic ${Buffer.from(`${account.username}:${account.password}`).toString("base64")}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non JSON answer (HTML error page) */
  }
  return { status: res.status, json, text: json ? "" : text.slice(0, 300) };
}

/** Metadata file ready to post: keys starting with "_" (documentation) removed, service password injected. */
export function loadMetadata(servicePassword) {
  const doc = JSON.parse(readFileSync(METADATA_FILE, "utf8"));
  const out = {};
  for (const [k, v] of Object.entries(doc)) if (!k.startsWith("_")) out[k] = v;
  if (servicePassword !== undefined) {
    out.users = (out.users ?? []).map((u) => (u.password === SERVICE_PASSWORD_PLACEHOLDER ? { ...u, password: servicePassword } : u));
  }
  return out;
}

/** Reads a /api/metadata answer (2.38+ envelope or legacy flat report). */
export function readImportReport(json) {
  const report = json?.response && (json.response.stats || json.response.typeReports) ? json.response : (json ?? {});
  const stats = report.stats ?? {};
  // Error reports are nested differently across DHIS2 versions (typeReports, validationReport, ...): collect every
  // errorReports list, wherever it sits in the answer.
  const errors = [];
  const walk = (node, klass) => {
    if (!node || typeof node !== "object" || errors.length >= 200) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, klass); return; }
    const k = typeof node.klass === "string" ? node.klass.split(".").pop() : klass;
    for (const [key, v] of Object.entries(node)) {
      if (key === "errorReports" && Array.isArray(v)) {
        for (const er of v) errors.push(`${k ?? "?"}: ${er?.message ?? er?.errorCode ?? "unknown error"}`);
      } else walk(v, k);
    }
  };
  walk(json, undefined);
  return {
    status: String(report.status ?? json?.status ?? "UNKNOWN").toUpperCase(),
    stats: { created: stats.created ?? 0, updated: stats.updated ?? 0, deleted: stats.deleted ?? 0, ignored: stats.ignored ?? 0, total: stats.total ?? 0 },
    errors,
  };
}
