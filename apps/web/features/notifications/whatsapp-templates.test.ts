import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/notifications",
  useSearchParams: () => new URLSearchParams(""),
}));

import { guidedWhatsappTemplates, splitWhatsappTemplates } from "./NotificationsAdmin";

describe("guided WhatsApp templates", () => {
  it("serves the alerts and the test message with one approved template, the code with another", () => {
    const t = guidedWhatsappTemplates(" mdp_alerte ", "", "mdp_code");
    expect(Object.keys(t).sort()).toEqual(["alert_escalated", "alert_raised", "alert_repeated", "channel_test", "contact_verification"]);
    expect(t.alert_raised).toEqual({ name: "mdp_alerte", language: "fr", params: ["title", "link"] });
    expect(t.channel_test).toEqual(t.alert_raised);
    expect(t.contact_verification).toEqual({ name: "mdp_code", language: "fr", params: ["code"], codeButton: true });
    expect(guidedWhatsappTemplates("", "fr", "")).toEqual({});
  });

  it("reads stored templates back into the guided fields and keeps only what they do not cover as advanced JSON", () => {
    const stored = {
      ...guidedWhatsappTemplates("mdp_alerte", "fr", "mdp_code"),
      // Server defaults are added on save: they must not make an entry look customised.
      alert_raised: { name: "mdp_alerte", language: "fr", params: ["title", "link"], codeButton: false },
      report_ready: { name: "mdp_rapport", language: "auto", params: ["title"] },
    };
    const split = splitWhatsappTemplates(stored);
    expect(split).toMatchObject({ alert: "mdp_alerte", language: "fr", code: "mdp_code" });
    expect(split.extra).toEqual({ report_ready: { name: "mdp_rapport", language: "auto", params: ["title"] } });
  });

  it("keeps an event that was customised by hand instead of overwriting it", () => {
    const stored = { ...guidedWhatsappTemplates("mdp_alerte", "fr", ""), alert_escalated: { name: "mdp_escalade", language: "fr", params: ["title", "link"] } };
    const split = splitWhatsappTemplates(stored);
    expect(split.alert).toBe("mdp_alerte");
    expect(split.extra).toEqual({ alert_escalated: { name: "mdp_escalade", language: "fr", params: ["title", "link"] } });
    expect(splitWhatsappTemplates(undefined)).toEqual({ alert: "", language: "fr", code: "", extra: {} });
  });
});
