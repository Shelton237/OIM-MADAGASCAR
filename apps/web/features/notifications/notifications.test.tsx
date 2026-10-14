import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { AckConfirm } from "./AckConfirm";
import { MyNotifications } from "./MyNotifications";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/account/notifications",
  useSearchParams: () => new URLSearchParams(""),
}));

const TOKEN = "a".repeat(43);

describe("acknowledgement link page", () => {
  it("never acknowledges on opening: the user confirms with a button", async () => {
    const posts: unknown[] = [];
    server.use(
      http.get("*/api/core/notifications/ack", () => HttpResponse.json({ alertId: "al1", status: "open" })),
      http.post("*/api/core/notifications/ack", async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ alertId: "al1", acknowledged: true });
      }),
    );
    renderWithProviders(<AckConfirm token={TOKEN} />, { user: ANALYST });
    const confirm = await screen.findByRole("button", { name: "Confirmer la prise en charge" });
    expect(posts).toHaveLength(0);
    await userEvent.click(confirm);
    await waitFor(() => expect(posts).toEqual([{ token: TOKEN }]));
    expect(await screen.findByText("Alerte prise en charge.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ouvrir l'alerte" })).toHaveAttribute("href", "/?alert=al1");
  });

  it("explains a used or foreign link", async () => {
    server.use(http.get("*/api/core/notifications/ack", () => HttpResponse.json({ error: "other_user" })));
    renderWithProviders(<AckConfirm token={TOKEN} />, { user: ANALYST });
    expect(await screen.findByText("Ce lien a été envoyé à une autre personne.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmer la prise en charge" })).toBeNull();
  });
});

describe("my notifications", () => {
  const contacts = [
    { channel: "sms", hint: null, verified: false, verifiedAt: null, consentAt: null, consentSource: null, revokedAt: null, pendingVerification: false },
    { channel: "whatsapp", hint: "•••• 43", verified: true, verifiedAt: "2026-10-01T10:00:00Z", consentAt: "2026-10-01T09:59:00Z", consentSource: "profile", revokedAt: null, pendingVerification: false },
  ];
  const prefs = ["dataset_awaiting_review", "comment_added", "dataset_validated", "dataset_rejected", "alert_raised", "alert_repeated", "alert_escalated", "ingestion_failure", "report_ready"].flatMap((event) =>
    ["email", "sms", "whatsapp"].map((channel) => ({ event, channel, enabled: channel === "email", digest: "immediate" })),
  );

  it("requires explicit consent before saving a number, and never shows a stored number", async () => {
    const posts: unknown[] = [];
    server.use(
      http.get("*/api/core/me/contacts", () => HttpResponse.json({ items: contacts })),
      http.get("*/api/core/notification-preferences", () => HttpResponse.json({ items: prefs })),
      http.post("*/api/core/me/contacts", async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ ...contacts[0], hint: "•••• 12", pendingVerification: true }, { status: 201 });
      }),
    );
    renderWithProviders(<MyNotifications />, { user: ANALYST });
    expect(await screen.findByText("Numéro enregistré : •••• 43")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Numéro de téléphone"), "+261 32 00 000 12");
    const save = screen.getByRole("button", { name: "Enregistrer et recevoir un code" });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/J'accepte de recevoir des notifications de la plateforme MDP par SMS/));
    await userEvent.click(save);
    await waitFor(() => expect(posts).toEqual([{ channel: "sms", phone: "+261 32 00 000 12", consent: true }]));
  });

  it("lets the user pick channels per event; SMS stays off without a verified number", async () => {
    const puts: unknown[] = [];
    server.use(
      http.get("*/api/core/me/contacts", () => HttpResponse.json({ items: contacts })),
      http.get("*/api/core/notification-preferences", () => HttpResponse.json({ items: prefs })),
      http.put("*/api/core/notification-preferences", async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json({ items: prefs });
      }),
    );
    renderWithProviders(<MyNotifications />, { user: ANALYST });
    expect(await screen.findByLabelText("Alerte déclenchée par SMS")).toBeDisabled();
    await userEvent.click(screen.getByLabelText("Alerte déclenchée par WhatsApp"));
    await waitFor(() => expect(puts).toEqual([{ preferences: [{ event: "alert_raised", channel: "whatsapp", enabled: true }] }]));
  });
});
