import type { NextRequest } from "next/server";
import { handleRequest } from "./features/shell/proxy-logic";

export function proxy(req: NextRequest) {
  return handleRequest(req);
}

export const config = {
  // API routes authenticate themselves; static assets and brand files are public.
  matcher: ["/((?!api|_next/static|_next/image|brand|favicon.ico).*)"],
};
