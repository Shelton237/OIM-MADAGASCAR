import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { ThresholdDialog } from "../thresholds/ThresholdDialog";
import { UserFormDialog } from "../users/UserFormDialog";
import { suggestCode as suggestCodeForTest } from "./CreateProjectDialog";
import { GettingStarted, useSetupSteps } from "./GettingStarted";

let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(search),
}));

const NOT_CONFIGURED = {
  status: "not_configured",
  baseUrl: null,
  authStatus: "unconfigured",
  tokenLast4: null,
  restServiceActive: false,
  lastSubmissionAt: null,
  lastError: null,
  catchUpIntervalMin: 15,
  failureCount: 0,
  alertAfterFailures: 3,
  alertRecipients: [],
};
const CONNECTED = { ...NOT_CONFIGURED, status: "ok", baseUrl: "https://kobo.example.org", authStatus: "ok", tokenSet: true, tokenLast4: "9f3a" };
const EMPTY_COVERAGE = { levels: [], sites: { total: 0, active: 0, withoutUnit: 0, withoutCoordinates: 0 }, currentBoundarySet: null };
const FORM = {
  id: "f1",
  assetUid: "aXyz",
  name: "FMP synthétique",
  versions: [],
  projectId: PROJECT.id,
  submissionCount: 0,
  attachmentsPolicy: "reference",
  normalisation: { time: { timezone: "Indian/Antananarivo" }, place: { districtField: "grp/district" }, subject: { kind: "individual", attributes: {} } },
};

function emptyInstance() {
  const posts: unknown[] = [];
  let attempt = 0;
  let projects: unknown[] = [];
  server.use(
    http.get("*/api/core/projects", () => HttpResponse.json({ items: projects })),
    http.get("*/api/core/periods", () => HttpResponse.json({ items: [] })),
    http.get("*/api/ingestion/connector", () => HttpResponse.json(NOT_CONFIGURED)),
    http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [] })),
    http.get("*/api/ingestion/units/completeness", () => HttpResponse.json(EMPTY_COVERAGE)),
    http.get("*/api/core/users", () => HttpResponse.json({ items: [], total: 1 })),
    http.post("*/api/core/projects", async ({ request }) => {
      const body = await request.json();
      posts.push(body);
      attempt += 1;
      if (attempt === 1)
        return HttpResponse.json({ error: { code: "validation_failed", message: "Invalid input", details: [{ path: ["code"], message: "Invalid string" }] } }, { status: 422 });
      projects = [PROJECT];
      return HttpResponse.json(PROJECT, { status: 201 });
    }),
  );
  return posts;
}

function StepsProbe() {
  const { steps, settled } = useSetupSteps();
  return <p data-testid="steps">{settled ? steps.map((s) => `${s.key}:${s.state}`).join(",") : "pending"}</p>;
}

beforeEach(() => {
  search = "";
  try {
    window.localStorage.clear();
  } catch {
    // Storage unavailable: nothing to clear.
  }
});

describe("Getting-started checklist", () => {
  it("lists every step of an empty instance with a link to the screen that completes it", async () => {
    emptyInstance();
    renderWithProviders(<GettingStarted />, { user: ADMIN, withContext: true });
    const card = await screen.findByRole("region", { name: "Mise en route" });
    expect(within(card).getByText("0 sur 8 étapes terminées")).toBeInTheDocument();
    expect(within(card).getAllByText("À faire")).toHaveLength(8);
    expect(within(card).getByRole("link", { name: "Configurer le connecteur KoBo" })).toHaveAttribute("href", "/admin/kobo");
    expect(within(card).getByRole("link", { name: "Rattacher les formulaires" })).toHaveAttribute("href", "/admin/forms");
    expect(within(card).getByRole("link", { name: "Saisir la correspondance des champs" })).toHaveAttribute("href", "/admin/forms");
    expect(within(card).getByRole("link", { name: "Importer le référentiel géographique" })).toHaveAttribute("href", "/admin/geo");
    expect(within(card).getByRole("link", { name: "Définir la règle de regroupement" })).toHaveAttribute("href", "/validation");
    expect(within(card).getByRole("link", { name: "Définir des seuils d'alerte" })).toHaveAttribute("href", "/admin/thresholds");
    expect(within(card).getByRole("link", { name: "Créer les comptes utilisateurs" })).toHaveAttribute("href", "/admin/users");
    // No API exposes the mail configuration: no SMTP step is invented.
    expect(within(card).queryByText(/SMTP/)).not.toBeInTheDocument();
  });

  it("creates the first project, with the server's field error shown next to the field", async () => {
    const posts = emptyInstance();
    renderWithProviders(<GettingStarted />, { user: ADMIN, withContext: true });
    const card = await screen.findByRole("region", { name: "Mise en route" });
    await userEvent.click(within(card).getByRole("button", { name: "Créer un projet" }));
    const dialog = await screen.findByRole("dialog", { name: "Nouveau projet" });
    await userEvent.type(within(dialog).getByLabelText("Nom du projet"), "Suivi des flux 2026");
    const code = within(dialog).getByLabelText("Code");
    expect(code).toHaveValue("suivi-des-flux-2026");
    await userEvent.click(within(dialog).getByRole("button", { name: "Créer le projet" }));

    expect(await within(dialog).findByText("Valeur refusée par le serveur : Invalid string")).toBeInTheDocument();
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Corrigez les champs signalés");

    await userEvent.click(within(dialog).getByRole("button", { name: "Créer le projet" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(posts).toEqual([
      { code: "suivi-des-flux-2026", name: "Suivi des flux 2026" },
      { code: "suivi-des-flux-2026", name: "Suivi des flux 2026" },
    ]);
  });

  it("opens the new-project dialog from the link of an empty screen", async () => {
    search = "create=project";
    emptyInstance();
    renderWithProviders(<GettingStarted />, { user: ADMIN, withContext: true });
    expect(await screen.findByRole("dialog", { name: "Nouveau projet" })).toBeInTheDocument();
  });

  it("can be hidden, and stays hidden for this user", async () => {
    emptyInstance();
    const first = renderWithProviders(<GettingStarted />, { user: ADMIN, withContext: true });
    const card = await screen.findByRole("region", { name: "Mise en route" });
    await userEvent.click(within(card).getByRole("button", { name: "Masquer la liste" }));
    expect(screen.queryByRole("region", { name: "Mise en route" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(`mdp_setup_dismissed:${ADMIN.id}`)).toBe("1");
    first.unmount();

    renderWithProviders(
      <>
        <StepsProbe />
        <GettingStarted />
      </>,
      { user: ADMIN, withContext: true },
    );
    await waitFor(() => expect(screen.getByTestId("steps")).not.toHaveTextContent("pending"));
    expect(screen.queryByRole("region", { name: "Mise en route" })).not.toBeInTheDocument();
  });

  it("disappears once every step is done", async () => {
    server.use(
      http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
      http.get("*/api/core/periods", () => HttpResponse.json({ items: [] })),
      http.get("*/api/ingestion/connector", () => HttpResponse.json(CONNECTED)),
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [FORM] })),
      http.get("*/api/ingestion/units/completeness", () =>
        HttpResponse.json({ ...EMPTY_COVERAGE, levels: [{ level: "region", total: 23, active: 23, withBoundary: 23, withoutBoundary: 0, withoutCode: 0 }] }),
      ),
      http.get("*/api/core/datasets/batching", () =>
        HttpResponse.json({ projectId: PROJECT.id, rule: { period: "week", splitBy: "none", timezone: "Indian/Antananarivo", autoCreate: true, initialState: "provisional", labelPattern: "{period}" }, isDefault: false, unbatched: 0, canConfigure: true }),
      ),
      http.get("*/api/analytics/thresholds", () => HttpResponse.json({ items: [{ id: "t1" }] })),
      http.get("*/api/core/users", () => HttpResponse.json({ items: [], total: 4 })),
    );
    renderWithProviders(
      <>
        <StepsProbe />
        <GettingStarted />
      </>,
      { user: ADMIN, withContext: true },
    );
    await waitFor(() =>
      expect(screen.getByTestId("steps")).toHaveTextContent(
        "project:done,connector:done,forms:done,mapping:done,geography:done,batching:done,thresholds:done,users:done",
      ),
    );
    expect(screen.queryByRole("region", { name: "Mise en route" })).not.toBeInTheDocument();
  });

  it("suggests a project code from the name", () => {
    expect(suggestCodeForTest("Évaluation Sud – Tuléar")).toBe("evaluation-sud-tulear");
    expect(suggestCodeForTest("  --FMP 2026--  ")).toBe("fmp-2026");
  });
});

describe("Field-level validation errors in admin forms", () => {
  it("shows the server's issues next to the user fields and lists the others", async () => {
    server.use(
      http.post("*/api/core/users", () =>
        HttpResponse.json(
          {
            error: {
              code: "validation_failed",
              message: "Invalid input",
              details: [
                { path: ["email"], message: "Domain not allowed" },
                { path: ["countryId"], message: "Unknown country" },
              ],
            },
          },
          { status: 422 },
        ),
      ),
    );
    renderWithProviders(<UserFormDialog onClose={() => undefined} onSaved={() => undefined} />, { user: ADMIN });
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Nom complet"), "Dan");
    const email = within(dialog).getByLabelText("Adresse électronique");
    await userEvent.type(email, "dan@example.org");
    await userEvent.click(within(dialog).getByRole("button", { name: "Créer" }));

    expect(await within(dialog).findByText("Valeur refusée par le serveur : Domain not allowed")).toBeInTheDocument();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email.getAttribute("aria-describedby")).toBeTruthy();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Corrigez les champs signalés");
    const others = within(dialog).getByRole("list", { name: "Autres erreurs signalées par le serveur" });
    expect(others).toHaveTextContent("countryId");
    expect(others).toHaveTextContent("Unknown country");
  });

  it("shows a refused threshold window next to the window field", async () => {
    server.use(
      http.get("*/api/analytics/indicators", () => HttpResponse.json({ items: [{ id: "i1", code: "arrivals", name: "Arrivées" }] })),
      http.post("*/api/analytics/thresholds", () =>
        HttpResponse.json({ error: { code: "validation_failed", message: "Invalid input", details: [{ path: ["rule", "days"], message: "Too big" }] } }, { status: 422 }),
      ),
    );
    renderWithProviders(<ThresholdDialog projectId={PROJECT.id} onClose={() => undefined} />, { user: ADMIN });
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Nom du seuil"), "Hausse");
    await userEvent.selectOptions(await within(dialog).findByLabelText("Indicateur"), "i1");
    await userEvent.type(within(dialog).getByLabelText("Hausse (%)"), "30");
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));

    expect(await within(dialog).findByText("Valeur refusée par le serveur : Too big")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Fenêtre (jours)")).toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByLabelText("Hausse (%)")).not.toHaveAttribute("aria-invalid");
  });
});
