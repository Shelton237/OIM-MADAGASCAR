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

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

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
          // Report-only first: violations show in the browser console without breaking the map (blob workers, tiles).
          // Switch to Content-Security-Policy once a release has run clean (docs/ops/production-deployment.md).
          { key: "Content-Security-Policy-Report-Only", value: CSP },
        ],
      },
    ];
  },
};

export default withNextIntl(config);
