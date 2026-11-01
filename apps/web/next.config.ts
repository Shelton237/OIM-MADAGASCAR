import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Shared configuration lives in the repository root (.env.local for development, real env vars in production).
for (const name of [".env.local", ".env"]) {
  const file = join(root, name);
  if (existsSync(file)) process.loadEnvFile(file);
}

// Pages get their Content-Security-Policy, with a per-request nonce, from proxy.ts (ADR-0026). API responses are JSON:
// nothing may be rendered, embedded or loaded from them.
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  transpilePackages: ["@mdp/shared", "@mdp/db", "@mdp/integrations", "@mdp/ingestion", "@mdp/analytics"],
  serverExternalPackages: ["@node-rs/argon2", "pg", "exceljs", "pizzip", "docxtemplater", "pg-boss", "nodemailer"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: API_CSP }],
      },
    ];
  },
};

export default withNextIntl(config);
