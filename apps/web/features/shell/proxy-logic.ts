import { NextResponse, type NextRequest } from "next/server";
import { buildCspHeaders, generateNonce, NONCE_HEADER } from "./csp";
import { PATH_HEADER, SESSION_COOKIE } from "./lib/constants";

const PUBLIC_PATHS = ["/login"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export interface ProxyOptions {
  /** `CSP_REPORT_ONLY=true`: observation mode, nothing is blocked (ADR-0026). */
  cspReportOnly?: boolean;
  /** Development server only (source maps need eval). */
  cspAllowEval?: boolean;
}

/**
 * First line of defence: pages other than the login page need a session cookie, otherwise the browser is sent to /login.
 * This is only an optimistic check (the cookie may be stale); layouts validate the session against the database
 * and the API validates it again on every call.
 *
 * Every page response also gets its Content Security Policy with a fresh nonce (ADR-0026). The policy is set on the
 * *request* headers too: Next.js reads the nonce there and tags its own inline scripts with it (which also forces the
 * page to render dynamically, as a nonce requires).
 */
export function handleRequest(req: NextRequest, options: ProxyOptions = {}): NextResponse {
  const { pathname, search } = req.nextUrl;
  const nonce = generateNonce();
  const csp = buildCspHeaders({ nonce, reportOnly: options.cspReportOnly, allowEval: options.cspAllowEval });
  const headers = new Headers(req.headers);
  // Always overwritten so a client cannot forge it; read by the layouts to build the post-login redirect.
  headers.set(PATH_HEADER, `${pathname}${search}`);
  headers.set(NONCE_HEADER, nonce);
  headers.delete("content-security-policy");
  headers.delete("content-security-policy-report-only");
  const cspEntries = Object.entries(csp).filter((e): e is [string, string] => typeof e[1] === "string");
  for (const [key, value] of cspEntries) headers.set(key, value);

  let res: NextResponse;
  if (!isPublicPath(pathname) && !req.cookies.get(SESSION_COOKIE)?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (pathname !== "/") url.searchParams.set("next", `${pathname}${search}`);
    res = NextResponse.redirect(url);
  } else {
    res = NextResponse.next({ request: { headers } });
  }
  for (const [key, value] of cspEntries) res.headers.set(key, value);
  return res;
}
