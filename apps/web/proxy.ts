import type { NextRequest } from "next/server";
import { handleRequest } from "./features/shell/proxy-logic";

// Read straight from the environment (like DEMO_MODE): the proxy must stay cheap and must never fail on a validation
// of unrelated variables. CSP_REPORT_ONLY is documented in .env.example and ADR-0026.
const options = {
  cspReportOnly: process.env.CSP_REPORT_ONLY === "true",
  cspAllowEval: process.env.NODE_ENV === "development",
};

export function proxy(req: NextRequest) {
  return handleRequest(req, options);
}

export const config = {
  // API routes authenticate themselves and get a static policy from next.config.ts; static assets and brand files are public.
  matcher: ["/((?!api|_next/static|_next/image|brand|favicon.ico).*)"],
};
