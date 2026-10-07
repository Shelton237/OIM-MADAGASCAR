import { describe, expect, it } from "vitest";
import "./helpers";
import { assertSameOrigin, clientIp, errorResponse, readCookie } from "../src/http";
import { ServiceError } from "../src/errors";

const req = (init: RequestInit & { url?: string } = {}) =>
  new Request(init.url ?? "http://localhost:3000/api/core/users", init);

describe("http helpers", () => {
  it("accepts same-origin and rejects cross-origin mutating requests", () => {
    expect(() => assertSameOrigin(req({ method: "POST", headers: { origin: "http://localhost:3000" } }))).not.toThrow();
    expect(() => assertSameOrigin(req({ method: "POST", headers: { origin: "https://evil.example" } }))).toThrow(ServiceError);
    expect(() => assertSameOrigin(req({ method: "DELETE", headers: { "sec-fetch-site": "cross-site" } }))).toThrow(ServiceError);
    expect(() => assertSameOrigin(req({ method: "GET", headers: { origin: "https://evil.example" } }))).not.toThrow();
  });

  it("reads cookies", () => {
    expect(readCookie(req({ headers: { cookie: "a=1; mdp_session=tok%20en; b=2" } }), "mdp_session")).toBe("tok en");
    expect(readCookie(req(), "mdp_session")).toBeNull();
  });

  it("takes the client IP from the trusted proxy hop, not from client-controlled entries", () => {
    // Default TRUSTED_PROXY_HOPS=1: last entry is the one appended by our proxy.
    expect(clientIp(req({ headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.5" } }))).toBe("203.0.113.5");
  });

  it("maps errors to JSON without leaking internals", async () => {
    const e = errorResponse(new Error("db password is hunter2"), "rid");
    expect(e.status).toBe(500);
    expect(await e.text()).not.toContain("hunter2");
    expect(errorResponse(new ServiceError("forbidden", "no"), "rid").status).toBe(403);
  });
});
