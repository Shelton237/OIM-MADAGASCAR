import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { ProjectsCard } from "./AdminOverview";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(""),
}));

const SECOND = { ...PROJECT, id: "p0000000-0000-4000-8000-000000000002", code: "ebola-2027", name: "Ebola 2027" };

describe("Projects card of the administration overview", () => {
  it("lists the projects and still offers to create one when a project already exists", async () => {
    const posts: unknown[] = [];
    let projects = [PROJECT];
    server.use(
      http.get("*/api/core/projects", () => HttpResponse.json({ items: projects })),
      http.get("*/api/core/periods", () => HttpResponse.json({ items: [] })),
      http.post("*/api/core/projects", async ({ request }) => {
        posts.push(await request.json());
        projects = [PROJECT, SECOND];
        return HttpResponse.json(SECOND, { status: 201 });
      }),
    );
    renderWithProviders(<ProjectsCard />, { user: ADMIN, withContext: true });
    const card = await screen.findByRole("region", { name: "Projets" });
    expect(await within(card).findByText("Flow monitoring")).toBeInTheDocument();
    expect(within(card).getByText("FMP-2026")).toBeInTheDocument();
    expect(within(card).getByText("1 projet")).toBeInTheDocument();

    await userEvent.click(within(card).getByRole("button", { name: "Nouveau projet" }));
    const dialog = await screen.findByRole("dialog", { name: "Nouveau projet" });
    await userEvent.type(within(dialog).getByLabelText("Nom du projet"), "Ebola 2027");
    expect(within(dialog).getByLabelText("Code")).toHaveValue("ebola-2027");
    await userEvent.click(within(dialog).getByRole("button", { name: "Créer le projet" }));

    await waitFor(() => expect(posts).toEqual([{ code: "ebola-2027", name: "Ebola 2027" }]));
    expect(await within(card).findByText("Ebola 2027")).toBeInTheDocument();
    expect(within(card).getByText("2 projets")).toBeInTheDocument();
  });

  it("says so when no project exists yet", async () => {
    server.use(
      http.get("*/api/core/projects", () => HttpResponse.json({ items: [] })),
      http.get("*/api/core/periods", () => HttpResponse.json({ items: [] })),
    );
    renderWithProviders(<ProjectsCard />, { user: ADMIN, withContext: true });
    const card = await screen.findByRole("region", { name: "Projets" });
    expect(await within(card).findByText("Pas encore de projet.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Nouveau projet" })).toBeInTheDocument();
  });
});
