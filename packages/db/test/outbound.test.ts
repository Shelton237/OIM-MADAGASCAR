import { describe, expect, it } from "vitest";
import { assertNotRedirect, assertOutboundUrl, createGuardedFetch, nonPublicCategory, OutboundRefusedError, parseIpv6, resolveOutboundUrl, type LookupAll } from "../src/outbound";

const STRICT = {};
const lookupOf =
  (map: Record<string, string[]>): LookupAll =>
  async (host) => {
    const list = map[host];
    if (!list) throw new Error("ENOTFOUND");
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

describe("outbound guard: address ranges", () => {
  it("refuses private, loopback, link-local, CGNAT, multicast and reserved IPv4", () => {
    for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.2.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255"]) {
      expect(nonPublicCategory(ip), ip).not.toBeNull();
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "41.188.1.1", "100.128.0.1"]) expect(nonPublicCategory(ip), ip).toBeNull();
  });

  it("refuses the same ranges in IPv6, including IPv4-mapped, NAT64 and 6to4 forms", () => {
    for (const ip of ["::", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "fe80::1", "fe80::1%eth0", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1"]) {
      expect(nonPublicCategory(ip), ip).not.toBeNull();
    }
    for (const ip of ["2606:4700:4700::1111", "::ffff:8.8.8.8", "2a00:1450:4007::200e"]) expect(nonPublicCategory(ip), ip).toBeNull();
  });

  it("parses IPv6 text forms", () => {
    expect(parseIpv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
    expect(parseIpv6("1::2:3")).toEqual([1, 0, 0, 0, 0, 0, 2, 3]);
    expect(parseIpv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseIpv6("1::2::3")).toBeNull();
  });
});

describe("outbound guard: URL checks without DNS", () => {
  const refusal = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(OutboundRefusedError);
      expect((e as OutboundRefusedError).status).toBe(422);
      expect((e as OutboundRefusedError).code).toBe("outbound_refused");
      return (e as OutboundRefusedError).reason;
    }
    return "accepted";
  };

  it("accepts a public https URL and refuses anything else", () => {
    expect(assertOutboundUrl("https://kf.kobotoolbox.org", "KoBo", STRICT).hostname).toBe("kf.kobotoolbox.org");
    expect(refusal(() => assertOutboundUrl("http://kf.kobotoolbox.org", "KoBo", STRICT))).toBe("insecure_scheme");
    expect(refusal(() => assertOutboundUrl("ftp://x.example.org", "KoBo", STRICT))).toBe("unsupported_scheme");
    expect(refusal(() => assertOutboundUrl("not a url", "KoBo", STRICT))).toBe("invalid_url");
    expect(refusal(() => assertOutboundUrl("https://user:pw@x.example.org", "KoBo", STRICT))).toBe("embedded_credentials");
    expect(refusal(() => assertOutboundUrl("https://localhost:8000", "KoBo", STRICT))).toBe("private_address");
    expect(refusal(() => assertOutboundUrl("https://api.localhost", "KoBo", STRICT))).toBe("private_address");
    expect(refusal(() => assertOutboundUrl("https://169.254.169.254/latest/meta-data", "KoBo", STRICT))).toBe("private_address");
    expect(refusal(() => assertOutboundUrl("https://[::1]:8443/", "KoBo", STRICT))).toBe("private_address");
    // WHATWG URL parsing turns decimal and hexadecimal hosts into dotted addresses: still refused.
    expect(refusal(() => assertOutboundUrl("https://2130706433/", "KoBo", STRICT))).toBe("private_address");
    expect(refusal(() => assertOutboundUrl("https://0x7f.1/", "KoBo", STRICT))).toBe("private_address");
  });

  it("allows plain http only with ALLOW_INSECURE_OUTBOUND and private hosts only when listed", () => {
    const env = { ALLOW_INSECURE_OUTBOUND: "true", OUTBOUND_ALLOWED_PRIVATE_HOSTS: "kobo.oim.local, 10.0.0.5,[::1]" };
    expect(assertOutboundUrl("http://kobo.oim.local", "KoBo", env).protocol).toBe("http:");
    expect(assertOutboundUrl("https://10.0.0.5", "KoBo", env).hostname).toBe("10.0.0.5");
    expect(assertOutboundUrl("https://[::1]/", "KoBo", env).hostname).toBe("[::1]");
    expect(refusal(() => assertOutboundUrl("https://10.0.0.6", "KoBo", env))).toBe("private_address");
    // The former variable is still read.
    expect(assertOutboundUrl("http://kf.kobotoolbox.org", "KoBo", { INTEGRATIONS_ALLOW_HTTP: "true" }).protocol).toBe("http:");
  });
});

describe("outbound guard: DNS and redirects", () => {
  it("refuses a host that resolves to any non-public address", async () => {
    const lookup = lookupOf({ "good.example.org": ["93.184.216.34"], "rebind.example.org": ["93.184.216.34", "10.0.0.1"], "v6.example.org": ["fd00::1"] });
    await expect(resolveOutboundUrl("https://good.example.org/x", "DHIS2", { lookup, env: STRICT })).resolves.toBeInstanceOf(URL);
    await expect(resolveOutboundUrl("https://rebind.example.org", "DHIS2", { lookup, env: STRICT })).rejects.toMatchObject({ reason: "private_address" });
    await expect(resolveOutboundUrl("https://v6.example.org", "DHIS2", { lookup, env: STRICT })).rejects.toMatchObject({ reason: "private_address" });
    await expect(resolveOutboundUrl("https://unknown.example.org", "DHIS2", { lookup, env: STRICT })).rejects.toMatchObject({ reason: "dns_failed" });
  });

  it("skips the DNS check for an allow-listed host", async () => {
    const lookup = lookupOf({ "kobo.oim.local": ["10.1.1.1"] });
    await expect(resolveOutboundUrl("https://kobo.oim.local", "KoBo", { lookup, env: { OUTBOUND_ALLOWED_PRIVATE_HOSTS: "kobo.oim.local" } })).resolves.toBeInstanceOf(URL);
    await expect(resolveOutboundUrl("https://kobo.oim.local", "KoBo", { lookup, env: STRICT })).rejects.toMatchObject({ reason: "private_address" });
  });

  it("asks fetch not to follow redirects and turns a 3xx into an error naming the target origin", async () => {
    const seen: RequestInit[] = [];
    const lookup = lookupOf({ "ai.example.org": ["93.184.216.34"] });
    const redirecting = createGuardedFetch({
      lookup,
      env: STRICT,
      label: "AI endpoint",
      inner: async (_u, init) => {
        seen.push(init ?? {});
        return new Response(null, { status: 307, headers: { location: "http://169.254.169.254/latest" } });
      },
    });
    const err = await redirecting("https://ai.example.org/v1", { method: "POST", headers: { authorization: "Bearer sk-secret-0001" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutboundRefusedError);
    expect((err as OutboundRefusedError).reason).toBe("redirect");
    expect((err as Error).message).toContain("http://169.254.169.254");
    expect((err as Error).message).not.toContain("sk-secret");
    expect(seen[0]?.redirect).toBe("manual");

    const ok = createGuardedFetch({ lookup, env: STRICT, inner: async () => Response.json({ ok: true }) });
    expect((await ok("https://ai.example.org/v1")).status).toBe(200);
    const blocked = createGuardedFetch({ lookup: lookupOf({ "ai.example.org": ["127.0.0.1"] }), env: STRICT, inner: async () => Response.json({}) });
    await expect(blocked("https://ai.example.org/v1")).rejects.toMatchObject({ reason: "private_address" });
  });

  it("lets non-redirect statuses through", () => {
    expect(() => assertNotRedirect(new Response(null, { status: 200 }))).not.toThrow();
    expect(() => assertNotRedirect(new Response(null, { status: 404 }))).not.toThrow();
    expect(() => assertNotRedirect(new Response(null, { status: 302 }))).toThrow(OutboundRefusedError);
  });
});
