import { describe, expect, it } from "vitest";
import { buildCspHeaders, CSP_REPORT_PATH, generateNonce, MAX_REPORTS_PER_REQUEST, parseCspReports } from "./csp";

const directives = (policy: string): Record<string, string> =>
  Object.fromEntries(
    policy
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name!, values.join(" ")];
      }),
  );

describe("buildCspHeaders (ADR-0026)", () => {
  it("enforces a nonce-based script policy without unsafe-inline or unsafe-eval", () => {
    const h = buildCspHeaders({ nonce: "abc123" });
    const enforced = directives(h["content-security-policy"]!);
    expect(enforced["script-src"]).toBe("'self' 'nonce-abc123' 'strict-dynamic'");
    expect(enforced["script-src"]).not.toContain("unsafe");
    expect(enforced["object-src"]).toBe("'none'");
    expect(enforced["base-uri"]).toBe("'self'");
    expect(enforced["frame-ancestors"]).toBe("'none'");
    expect(enforced["form-action"]).toBe("'self'");
    expect(enforced["connect-src"]).toBe("'self'");
    expect(enforced["img-src"]).toBe("'self' data: blob:");
    expect(enforced["font-src"]).toBe("'self'");
    expect(enforced["worker-src"]).toBe("'self' blob:");
    expect(enforced["child-src"]).toBe("blob:");
    expect(enforced["report-uri"]).toBe(CSP_REPORT_PATH);
    expect(enforced["report-to"]).toBe("csp");
    expect(h["content-security-policy"]).not.toContain("unsafe-eval");
    // Styles keep unsafe-inline (server-rendered style attributes); documented exception.
    expect(enforced["style-src"]).toBe("'self' 'unsafe-inline'");
    expect(h["reporting-endpoints"]).toBe(`csp="${CSP_REPORT_PATH}"`);
  });

  it("adds a stricter report-only policy (no inline styles) next to the enforced one", () => {
    const h = buildCspHeaders({ nonce: "abc123" });
    const strict = directives(h["content-security-policy-report-only"]);
    expect(strict["style-src"]).toBe("'self' 'nonce-abc123'");
    expect(strict["script-src"]).toBe("'self' 'nonce-abc123' 'strict-dynamic'");
    expect(strict["report-uri"]).toBe(CSP_REPORT_PATH);
  });

  it("switches to observation mode with CSP_REPORT_ONLY: the enforced text is sent as report-only, nothing is enforced", () => {
    const h = buildCspHeaders({ nonce: "n1", reportOnly: true });
    expect(h["content-security-policy"]).toBeUndefined();
    expect(directives(h["content-security-policy-report-only"])["style-src"]).toBe("'self' 'unsafe-inline'");
    expect(h["content-security-policy-report-only"]).toContain("'nonce-n1'");
  });

  it("allows eval only when asked (development server), never in the strict report-only policy", () => {
    const h = buildCspHeaders({ nonce: "n1", allowEval: true });
    expect(directives(h["content-security-policy"]!)["script-src"]).toContain("'unsafe-eval'");
    expect(h["content-security-policy-report-only"]).not.toContain("unsafe-eval");
  });
});

describe("generateNonce", () => {
  it("returns 128 bits of base64 and a different value on each call", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const n = generateNonce();
      expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      seen.add(n);
    }
    expect(seen.size).toBe(100);
  });
});

describe("parseCspReports", () => {
  it("reads the report-uri format and keeps a summary without query strings", () => {
    const [r] = parseCspReports({
      "csp-report": {
        "document-uri": "https://mdp.example/projects/42?token=secret#frag",
        "violated-directive": "script-src-elem",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://cdn.evil.example/x.js?sid=123",
        "source-file": "https://mdp.example/_next/static/chunks/app.js?v=1",
        "line-number": 12,
        "original-policy": "default-src 'self'; ...",
        disposition: "enforce",
      },
    });
    expect(r).toEqual({
      directive: "script-src-elem",
      blocked: "https://cdn.evil.example/x.js",
      document: "https://mdp.example/projects/42",
      source: "https://mdp.example/_next/static/chunks/app.js",
      line: 12,
      disposition: "enforce",
    });
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(JSON.stringify(r)).not.toContain("original-policy");
  });

  it("reads the Reporting API format, keeps keyword sources and ignores other report types", () => {
    const out = parseCspReports([
      { type: "csp-violation", url: "https://mdp.example/", body: { documentURL: "https://mdp.example/map", effectiveDirective: "style-src-attr", blockedURL: "inline", disposition: "report" } },
      { type: "deprecation", body: { id: "x" } },
      { type: "csp-violation", body: { documentURL: "https://mdp.example/", effectiveDirective: "script-src", blockedURL: "eval", lineNumber: "7" } },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ directive: "style-src-attr", blocked: "inline", document: "https://mdp.example/map", disposition: "report", source: null });
    expect(out[1]).toMatchObject({ directive: "script-src", blocked: "eval", line: null, disposition: "enforce" });
  });

  it("ignores garbage and caps the number of reports", () => {
    expect(parseCspReports("x")).toEqual([]);
    expect(parseCspReports({ "csp-report": "nope" })).toEqual([]);
    expect(parseCspReports({ "csp-report": { "blocked-uri": "x" } })).toEqual([]); // no directive
    const many = Array.from({ length: MAX_REPORTS_PER_REQUEST + 10 }, () => ({ type: "csp-violation", body: { effectiveDirective: "img-src" } }));
    expect(parseCspReports(many)).toHaveLength(MAX_REPORTS_PER_REQUEST);
    // Long values are truncated.
    const [long] = parseCspReports({ "csp-report": { "effective-directive": "x".repeat(500) } });
    expect(long!.directive).toHaveLength(200);
  });
});
