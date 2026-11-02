import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { FeedPage } from "./FeedPage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/feed",
  useSearchParams: () => new URLSearchParams(""),
}));

const manager: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "project_manager" }] };
const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] };

const existing = {
  id: "t1",
  projectId: PROJECT.id,
  label: "Ministère de la santé",
  tokenHint: "mdpf_ab12",
  scope: { collections: ["Aggregates"], levels: ["district"], allowUrlKey: false },
  expiresAt: null,
  revokedAt: null,
  lastAccessAt: "2026-11-01T06:00:00Z",
  requestCount: 42,
  rowCount: 12345,
  createdAt: "2026-10-01T10:00:00Z",
  status: "active",
};

beforeEach(() => {
  mockContext();
  server.use(http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [] })));
});

describe("Validated data feed console", () => {
  it("shows the feed address, the tokens with their volume, and issues a token shown once", async () => {
    const posts: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/integrations/feed-tokens", () => HttpResponse.json({ items: [existing] })),
      http.post("*/api/integrations/feed-tokens", async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...existing, id: "t2", label: "OMS", token: "mdpf_SECRET-VALUE-0001" }, { status: 201 });
      }),
    );
    renderWithProviders(<FeedPage />, { user: ADMIN, withContext: true });
    expect(await screen.findByText("Ministère de la santé")).toBeInTheDocument();
    expect(screen.getByText(`${window.location.origin}/api/integrations/feed/${PROJECT.code}`)).toBeInTheDocument();
    expect(screen.getByText(/42 requêtes servies, 12.345 lignes/)).toBeInTheDocument();
    expect(screen.getByText(/Aggregates · District/)).toBeInTheDocument();
    // The stored token never appears: only its prefix.
    expect(screen.getByText("mdpf_ab12…")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Partenaire"), "OMS");
    await userEvent.click(screen.getByLabelText("Sites"));
    await userEvent.click(screen.getByLabelText("Point de suivi"));
    await userEvent.click(screen.getByLabelText("Accepter le jeton en paramètre d'adresse (clé Web API)"));
    await userEvent.click(screen.getByRole("button", { name: "Créer le jeton" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ projectId: PROJECT.id, label: "OMS", scope: { collections: ["Sites"], levels: ["site"], allowUrlKey: true }, expiresAt: null });
    expect(await screen.findByText("mdpf_SECRET-VALUE-0001")).toBeInTheDocument();
    expect(screen.getByText(/ne sera plus jamais affiché/)).toBeInTheDocument();
  });

  it("revokes a token after confirmation and lists the last accesses", async () => {
    const deletes: string[] = [];
    server.use(
      http.get("*/api/integrations/feed-tokens", () => HttpResponse.json({ items: [existing] })),
      http.get("*/api/integrations/feed-tokens/t1/accesses", () =>
        HttpResponse.json({ items: [{ accessedAt: "2026-11-01T06:00:00Z", collection: "Aggregates", format: "json", period: { from: "2026-10-01" }, status: 200, rowCount: 310, durationMs: 42 }] }),
      ),
      http.delete("*/api/integrations/feed-tokens/:id", ({ params }) => {
        deletes.push(String(params.id));
        return HttpResponse.json({ ...existing, revokedAt: "2026-11-02T00:00:00Z", status: "revoked" });
      }),
    );
    renderWithProviders(<FeedPage />, { user: manager, withContext: true });
    await userEvent.click(await screen.findByRole("button", { name: "Voir les derniers accès" }));
    expect(await screen.findByText("310")).toBeInTheDocument();
    expect(screen.getByText("Servi (200)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Révoquer le jeton de Ministère de la santé" }));
    await userEvent.click(await screen.findByRole("button", { name: "Révoquer" }));
    await waitFor(() => expect(deletes).toEqual(["t1"]));
  });

  it("refuses the console to an analyst", async () => {
    renderWithProviders(<FeedPage />, { user: analyst, withContext: true });
    expect(await screen.findByText(/n'avez pas/i)).toBeInTheDocument();
  });
});
