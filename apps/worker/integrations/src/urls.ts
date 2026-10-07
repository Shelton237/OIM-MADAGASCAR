import { ServiceError } from "@mdp/db";

/**
 * Outbound endpoints are configured by administrators. They must use HTTPS; plain HTTP is accepted only for
 * loopback hosts or when INTEGRATIONS_ALLOW_HTTP=true (private networks, test instances).
 */
export function assertOutboundUrl(raw: string, label = "URL"): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ServiceError("validation_failed", `${label} is not a valid URL`);
  }
  if (url.username || url.password) throw new ServiceError("validation_failed", `${label} must not embed credentials`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && (loopback || process.env.INTEGRATIONS_ALLOW_HTTP === "true")) return url;
  throw new ServiceError("validation_failed", `${label} must use https`);
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
