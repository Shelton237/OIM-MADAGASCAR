import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER, SESSION_COOKIE } from "./lib/constants";

const PUBLIC_PATHS = ["/login"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * First line of defence: pages other than the login page need a session cookie, otherwise the browser is sent to /login.
 * This is only an optimistic check (the cookie may be stale); layouts validate the session against the database
 * and the API validates it again on every call.
 */
export function handleRequest(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;
  const headers = new Headers(req.headers);
  // Always overwritten so a client cannot forge it; read by the layouts to build the post-login redirect.
  headers.set(PATH_HEADER, `${pathname}${search}`);

  if (!isPublicPath(pathname) && !req.cookies.get(SESSION_COOKIE)?.value) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (pathname !== "/") url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }
  return NextResponse.next({ request: { headers } });
}
