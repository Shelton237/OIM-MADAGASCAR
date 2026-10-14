import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ServiceError } from "./errors";

/**
 * Guard for every outbound call to an administrator-configured URL (KoBo, DHIS2, AI provider): server-side request
 * forgery protection (ADR-0022, docs/architecture.md §6).
 *
 * - HTTPS only; plain HTTP only when ALLOW_INSECURE_OUTBOUND=true (local development, tests). The former
 *   INTEGRATIONS_ALLOW_HTTP=true is read as an alias.
 * - No credentials embedded in the URL.
 * - The host must resolve only to public addresses: loopback, private, link-local, CGNAT, multicast, documentation and
 *   other reserved IPv4/IPv6 ranges are refused, unless the host name (or the literal address) is listed in
 *   OUTBOUND_ALLOWED_PRIVATE_HOSTS (comma-separated, for an on-premises KoBo server).
 * - Redirects are never followed: a 3xx answer is an error that names the target origin.
 *
 * `assertOutboundUrl` is synchronous (no DNS) and runs when a URL is saved; `resolveOutboundUrl` adds the DNS check and
 * runs before each network call; `guardedFetch` wraps fetch with both and with `redirect: "manual"`.
 */

export type OutboundRefusal = "invalid_url" | "unsupported_scheme" | "insecure_scheme" | "embedded_credentials" | "private_address" | "dns_failed" | "redirect";

/** Public code `outbound_refused` (HTTP 422) with `details.reason`. Its message never contains a secret. */
export class OutboundRefusedError extends ServiceError {
  constructor(
    readonly reason: OutboundRefusal,
    message: string,
  ) {
    super("validation_failed", message, { reason });
    Object.defineProperty(this, "code", { value: "outbound_refused", enumerable: true });
    this.name = "OutboundRefusedError";
  }
}

export interface OutboundEnvVars {
  ALLOW_INSECURE_OUTBOUND?: string;
  INTEGRATIONS_ALLOW_HTTP?: string;
  OUTBOUND_ALLOWED_PRIVATE_HOSTS?: string;
}
/** The variables above, or the whole process environment (whose declared type differs between Node and Next.js). */
export type OutboundEnv = OutboundEnvVars | NodeJS.ProcessEnv;
const vars = (env: OutboundEnv): OutboundEnvVars => env as OutboundEnvVars;

export function insecureOutboundAllowed(env: OutboundEnv = process.env): boolean {
  const e = vars(env);
  return e.ALLOW_INSECURE_OUTBOUND === "true" || e.INTEGRATIONS_ALLOW_HTTP === "true";
}

/** Lower-case host names or literal addresses (IPv6 without brackets) allowed to resolve to a non-public address. */
export function allowedPrivateHosts(env: OutboundEnv = process.env): Set<string> {
  return new Set(
    (vars(env).OUTBOUND_ALLOWED_PRIVATE_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase().replace(/^\[|\]$/g, ""))
      .filter(Boolean),
  );
}

// ------------------------------------------------------------------------------------------------ address ranges

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKED: [string, number, string][] = [
  ["0.0.0.0", 8, "this network"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "carrier-grade NAT"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local"],
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "IETF protocol assignments"],
  ["192.0.2.0", 24, "documentation"],
  ["192.88.99.0", 24, "6to4 relay"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["198.51.100.0", 24, "documentation"],
  ["203.0.113.0", 24, "documentation"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];

function ipv4Category(ip: string): string | null {
  const n = ipv4ToInt(ip);
  if (n === null) return "invalid";
  for (const [base, bits, label] of V4_BLOCKED) {
    const b = ipv4ToInt(base)!;
    const size = 2 ** (32 - bits);
    if (n >= b && n < b + size) return label;
  }
  return null;
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. Handles "::" and a trailing dotted IPv4. */
export function parseIpv6(raw: string): number[] | null {
  let ip = raw.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  let tail: number[] = [];
  if (ip.includes(".")) {
    const i = ip.lastIndexOf(":");
    const v4 = ipv4ToInt(ip.slice(i + 1));
    if (v4 === null) return null;
    tail = [v4 >>> 16, v4 & 0xffff];
    ip = ip.slice(0, i + 1);
    if (!ip.endsWith("::")) ip = ip.slice(0, -1);
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const split = (s: string) => (s === "" ? [] : s.split(":"));
  const head = split(halves[0]!);
  const rest = halves.length === 2 ? split(halves[1]!) : [];
  if (![...head, ...rest].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const hex = (list: string[]) => list.map((g) => parseInt(g, 16));
  const count = head.length + rest.length + tail.length;
  if (halves.length === 2) {
    if (count > 7) return null;
    return [...hex(head), ...new Array<number>(8 - count).fill(0), ...hex(rest), ...tail];
  }
  return count === 8 ? [...hex(head), ...tail] : null;
}

function ipv6Category(ip: string): string | null {
  const g = parseIpv6(ip);
  if (!g) return "invalid";
  const embedded = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const allZero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (allZero(0, 8)) return "unspecified";
  if (allZero(0, 7) && g[7] === 1) return "loopback";
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judged by the embedded IPv4 address.
  if (allZero(0, 5) && g[5] === 0xffff) return ipv4Category(embedded(g[6]!, g[7]!));
  if (allZero(0, 6)) return ipv4Category(embedded(g[6]!, g[7]!)) ?? "IPv4-compatible";
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address that must be public too.
  if (g[0] === 0x64 && g[1] === 0xff9b && allZero(2, 6)) return ipv4Category(embedded(g[6]!, g[7]!));
  if (g[0] === 0x2002) return ipv4Category(embedded(g[1]!, g[2]!));
  const first = g[0]!;
  if (first === 0x0100 && allZero(1, 4)) return "discard-only";
  if (first === 0x2001 && g[1]! < 0x0200) return "IETF protocol assignments";
  if (first === 0x2001 && g[1] === 0x0db8) return "documentation";
  if ((first & 0xfe00) === 0xfc00) return "unique local";
  if ((first & 0xffc0) === 0xfe80) return "link-local";
  if ((first & 0xffc0) === 0xfec0) return "site-local";
  if ((first & 0xff00) === 0xff00) return "multicast";
  return null;
}

/** Null for a public unicast address; otherwise the name of the range that makes it unusable from the platform. */
export function nonPublicCategory(ip: string): string | null {
  const v = isIP(ip.replace(/^\[|\]$/g, "").replace(/%.*$/, ""));
  if (v === 4) return ipv4Category(ip);
  if (v === 6) return ipv6Category(ip);
  return "invalid";
}

// ------------------------------------------------------------------------------------------------ checks

const bareHost = (u: URL) => u.hostname.toLowerCase().replace(/^\[|\]$/g, "");

function isLocalName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost");
}

/**
 * Synchronous checks (no DNS): parsable, http(s), HTTPS unless insecure is allowed, no embedded credentials, and a
 * literal address or "localhost" only when allow-listed. Throws OutboundRefusedError.
 */
export function assertOutboundUrl(raw: string | URL, label = "URL", env: OutboundEnv = process.env): URL {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    throw new OutboundRefusedError("invalid_url", `${label} is not a valid URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new OutboundRefusedError("unsupported_scheme", `${label} must use https`);
  if (url.username || url.password) throw new OutboundRefusedError("embedded_credentials", `${label} must not embed credentials`);
  if (url.protocol === "http:" && !insecureOutboundAllowed(env)) {
    throw new OutboundRefusedError("insecure_scheme", `${label} must use https (plain http needs ALLOW_INSECURE_OUTBOUND=true)`);
  }
  const host = bareHost(url);
  const allowed = allowedPrivateHosts(env);
  if (!allowed.has(host)) {
    if (isLocalName(host)) throw new OutboundRefusedError("private_address", `${label} points to a loopback host (allow it with OUTBOUND_ALLOWED_PRIVATE_HOSTS)`);
    if (isIP(host)) {
      const cat = nonPublicCategory(host);
      if (cat) throw new OutboundRefusedError("private_address", `${label} points to a non-public address (${cat}); allow it with OUTBOUND_ALLOWED_PRIVATE_HOSTS`);
    }
  }
  return url;
}

export type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;
export const defaultLookup: LookupAll = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * `assertOutboundUrl` plus DNS: every address the host resolves to must be public, unless the host is allow-listed.
 * Residual risk: the HTTP client resolves the name again (DNS rebinding between the two lookups is not prevented).
 */
export async function resolveOutboundUrl(raw: string | URL, label = "URL", deps: { lookup?: LookupAll; env?: OutboundEnv } = {}): Promise<URL> {
  const env = deps.env ?? process.env;
  const url = assertOutboundUrl(raw, label, env);
  const host = bareHost(url);
  if (allowedPrivateHosts(env).has(host) || isIP(host)) return url; // literal addresses were judged above
  let addresses: { address: string }[];
  try {
    addresses = await (deps.lookup ?? defaultLookup)(host);
  } catch {
    throw new OutboundRefusedError("dns_failed", `${label}: the host name ${host} could not be resolved`);
  }
  if (!addresses.length) throw new OutboundRefusedError("dns_failed", `${label}: the host name ${host} could not be resolved`);
  for (const a of addresses) {
    const cat = nonPublicCategory(a.address);
    if (cat) throw new OutboundRefusedError("private_address", `${label}: ${host} resolves to a non-public address (${cat}); allow it with OUTBOUND_ALLOWED_PRIVATE_HOSTS`);
  }
  return url;
}

/** Throws OutboundRefusedError("redirect") for a 3xx answer (redirects are never followed with credentials). */
export function assertNotRedirect(res: Response, label = "URL"): void {
  if (res.status < 300 || res.status > 399) return;
  let target = "";
  const location = res.headers.get("location");
  if (location) {
    try {
      target = ` to ${new URL(location, res.url || "http://invalid.invalid").origin}`;
    } catch {
      target = "";
    }
  }
  void res.body?.cancel().catch(() => undefined);
  throw new OutboundRefusedError("redirect", `${label} answered with a redirect (HTTP ${res.status})${target}: configure the final URL instead`);
}

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * fetch with the SSRF guard: URL and DNS checks before the call, `redirect: "manual"`, and a 3xx answer turned into an
 * OutboundRefusedError. `inner` and `lookup` are injectable for tests.
 */
export function createGuardedFetch(opts: { label?: string; inner?: FetchFn; lookup?: LookupAll; env?: OutboundEnv } = {}): FetchFn {
  return async (input, init) => {
    const url = await resolveOutboundUrl(input, opts.label ?? "URL", { lookup: opts.lookup, env: opts.env });
    const res = await (opts.inner ?? ((u, i) => fetch(u, i)))(url.toString(), { ...init, redirect: "manual" });
    assertNotRedirect(res, opts.label ?? "URL");
    return res;
  };
}

/** Default guarded fetch (global fetch, system DNS). */
export const guardedFetch: FetchFn = (input, init) => createGuardedFetch()(input, init);
