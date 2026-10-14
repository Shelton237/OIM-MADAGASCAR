import { assertOutboundUrl as assertUrl, createGuardedFetch } from "@mdp/db";

/**
 * Outbound endpoints are configured by administrators. The rules (HTTPS only unless ALLOW_INSECURE_OUTBOUND=true, no
 * private or reserved address unless listed in OUTBOUND_ALLOWED_PRIVATE_HOSTS, no redirect) live in @mdp/db
 * (`outbound.ts`), shared with the KoBo client (ADR-0022).
 */
export function assertOutboundUrl(raw: string, label = "URL"): URL {
  return assertUrl(raw, label);
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Default fetch of the AI and DHIS2 connectors: DNS check of the host, redirects refused. */
export function guardedFetchFor(label: string): FetchLike {
  const f = createGuardedFetch({ label });
  return (input, init) => f(input, init);
}
