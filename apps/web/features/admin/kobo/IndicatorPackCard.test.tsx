import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { IndicatorPackCard } from "./IndicatorPackCard";

const FMR = "f0000000-0000-4000-8000-000000000001";
const FMS_A = "f0000000-0000-4000-8000-000000000002";
const FMS_B = "f0000000-0000-4000-8000-000000000003";

function pack(fmsCandidates: { formId: string; name: string; offline: boolean }[]) {
  return {
    items: [
      {
        key: "dtm",
        label: { fr: "Suivi des flux DTM", en: "DTM flow monitoring" },
        indicators: 38,
        roles: [
          { role: "fmr", label: { fr: "Registre (FMR)", en: "Register (FMR)" }, candidates: [{ formId: FMR, name: "Registre Mahajanga", offline: false }] },
          { role: "fms", label: { fr: "Enquête (FMS)", en: "Survey (FMS)" }, candidates: fmsCandidates },
        ],
      },
    ],
  };
}

describe("Project indicators card (indicator packs)", () => {
  it("asks nothing from the server before a project is chosen, then applies the pack with the chosen forms and shows what was done", async () => {
    const asked: string[] = [];
    const posts: unknown[] = [];
    server.use(
      http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
      http.get("*/api/analytics/indicator-packs", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("projectId") ?? "");
        return HttpResponse.json(
          pack([
            { formId: FMS_A, name: "Enquête A", offline: false },
            { formId: FMS_B, name: "Enquête B", offline: false },
          ]),
        );
      }),
      http.post("*/api/analytics/indicator-packs", async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({
          pack: "dtm",
          forms: {},
          created: ["observed", "entries"],
          existing: ["exits"],
          skipped: [{ code: "site_destination", reason: "questions", missing: ["region_destination"] }],
          settings: { sitePages: ["entries"], map: true },
        });
      }),
    );
    renderWithProviders(<IndicatorPackCard />, { user: ADMIN });
    const card = await screen.findByRole("region", { name: "Indicateurs du projet" });
    const project = await within(card).findByLabelText("Projet");
    await within(card).findByRole("option", { name: PROJECT.name });
    expect(asked).toEqual([]);

    await userEvent.selectOptions(project, PROJECT.id);
    expect(await within(card).findByText("Registre Mahajanga")).toBeInTheDocument();
    expect(asked).toEqual([PROJECT.id]);
    // Two forms match the survey: the choice is asked before anything can be created.
    const create = within(card).getByRole("button", { name: "Créer les indicateurs (38)" });
    expect(create).toBeDisabled();
    expect(within(card).getByText("Plusieurs formulaires du projet correspondent : choisissez celui à utiliser.")).toBeInTheDocument();
    await userEvent.selectOptions(within(card).getByRole("combobox", { name: "Formulaire pour : Enquête (FMS)" }), FMS_B);
    expect(create).toBeEnabled();

    await userEvent.click(create);
    await waitFor(() => expect(posts).toEqual([{ projectId: PROJECT.id, pack: "dtm", forms: { fmr: FMR, fms: FMS_B } }]));
    const status = await within(card).findByRole("status");
    expect(within(status).getByText("2 indicateurs créés")).toBeInTheDocument();
    expect(within(status).getByText("1 déjà présent, laissé tel quel")).toBeInTheDocument();
    expect(within(status).getByText("1 non créé")).toBeInTheDocument();
    expect(within(status).getByText(/question absente du questionnaire : region_destination/)).toBeInTheDocument();
  });

  it("does not offer to create from a form that is not attached to KoBo yet", async () => {
    server.use(
      http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
      http.get("*/api/analytics/indicator-packs", () => HttpResponse.json(pack([{ formId: FMS_A, name: "Enquête importée", offline: true }]))),
    );
    renderWithProviders(<IndicatorPackCard />, { user: ADMIN });
    const card = await screen.findByRole("region", { name: "Indicateurs du projet" });
    await within(card).findByRole("option", { name: PROJECT.name });
    await userEvent.selectOptions(within(card).getByLabelText("Projet"), PROJECT.id);
    expect(await within(card).findByText("À rattacher à KoBo")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Créer les indicateurs (38)" })).toBeDisabled();
  });

  it("is not shown to a user who cannot configure any project", async () => {
    server.use(http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })));
    const { container } = renderWithProviders(<IndicatorPackCard />, { user: ANALYST });
    await waitFor(() => expect(container.querySelector("select")).toBeNull());
    expect(screen.queryByRole("region", { name: "Indicateurs du projet" })).toBeNull();
  });
});
