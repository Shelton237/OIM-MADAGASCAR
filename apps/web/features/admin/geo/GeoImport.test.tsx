import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import adminEn from "@/messages/parts/admin.en.json";
import adminFr from "@/messages/parts/admin.fr.json";
import { GeoPage } from "./GeoPage";

// One feature per boundary request, so the chunked sending (appendTo) is exercised with a small file.
vi.mock("./import-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./import-model")>();
  return { ...actual, chunkFeatures: (features: unknown[]) => features.map((f) => [f]) };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/geo",
  useSearchParams: () => new URLSearchParams(),
}));

const manager: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "project_manager" }] };

const SITE = {
  id: "s1",
  code: "S-1",
  name: "Port de Mahajanga",
  type: "point_of_entry",
  latitude: -15.7,
  longitude: 46.3,
  unitId: "u1",
  unitName: "Mahajanga I",
  unitAssignment: "auto",
  iomCode: null,
  dhis2OrgUnitId: null,
  active: true,
};
const CODES = [
  { id: "u1", level: "district", code: "MG1101", name: "Tana I", status: "active", hasBoundary: false },
  { id: "u2", level: "district", code: "MG1102", name: "Tana II", status: "active", hasBoundary: false },
];

beforeEach(() => {
  server.use(
    http.get("*/api/ingestion/quarantine", () => HttpResponse.json({ items: [], total: 0 })),
    http.get("*/api/ingestion/units/codes", () => HttpResponse.json({ items: CODES })),
    http.get("*/api/ingestion/sites", () => HttpResponse.json({ items: [SITE], total: 1 })),
  );
});

const file = (content: string, name: string, type: string) => new File([content], name, { type });

async function openTab(name: string) {
  await userEvent.click(screen.getByRole("tab", { name }));
}

describe("Geography tabs and rights", () => {
  it("shows the import tab and site edition to administrators only (the API refuses the others anyway)", async () => {
    renderWithProviders(<GeoPage />, { user: manager });
    expect(screen.getByRole("tab", { name: "Couverture" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Import du référentiel" })).not.toBeInTheDocument();
    await openTab("Sites de suivi");
    expect(await screen.findByText("Port de Mahajanga")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter un site" })).not.toBeInTheDocument();
    expect(screen.queryByText("Importer des sites (CSV)")).not.toBeInTheDocument();
  });
});

describe("Coverage", () => {
  it("counts units per level, units without boundary and incomplete sites", async () => {
    server.use(
      http.get("*/api/ingestion/units/completeness", () =>
        HttpResponse.json({
          levels: [
            { level: "region", total: 23, active: 22, withBoundary: 22, withoutBoundary: 0, withoutCode: 0 },
            { level: "district", total: 119, active: 119, withBoundary: 110, withoutBoundary: 9, withoutCode: 1 },
            { level: "commune", total: 0, active: 0, withBoundary: 0, withoutBoundary: 0, withoutCode: 0 },
          ],
          sites: { total: 12, active: 11, withoutUnit: 2, withoutCoordinates: 1 },
          currentBoundarySet: null,
        }),
      ),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Couverture");
    const district = (await screen.findByRole("rowheader", { name: "District" })).closest("tr") as HTMLElement;
    expect(within(district).getAllByRole("cell").map((c) => c.textContent)).toEqual(["119", "119", "110", "9", "1"]);
    expect(screen.getByText(/Aucun jeu de limites courant/)).toBeInTheDocument();
    expect(screen.getByText("Sites sans unité de rattachement").nextSibling).toHaveTextContent("2");
    expect(screen.getByText("Sites sans coordonnées (0, 0)").nextSibling).toHaveTextContent("1");
  });
});

describe("Units import", () => {
  const csv = "﻿code;nom;niveau;parent\r\nMG11;Analamanga;Région;\r\nMG1101;Tana I;district;MG11\r\nMG1102;;district;MG11\r\n";

  it("maps the columns, validates per line, dry-runs, then imports in order and shows the result", async () => {
    const calls: { dryRun: string | null; rows: { level: string; name: string }[] }[] = [];
    server.use(
      http.post("*/api/ingestion/units/import", async ({ request }) => {
        const dryRun = new URL(request.url).searchParams.get("dryRun");
        const body = (await request.json()) as { rows: { level: string; name: string }[] };
        calls.push({ dryRun, rows: body.rows });
        return dryRun
          ? HttpResponse.json({ created: 1, updated: 0, unchanged: 0, aliasesAdded: 0, errors: [{ row: 2, message: 'Parent region with code "MG11" not found' }], dryRun: true })
          : HttpResponse.json({ created: 2, updated: 0, unchanged: 0, aliasesAdded: 0, errors: [], dryRun: false });
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Import du référentiel");
    await userEvent.upload(screen.getByLabelText("Fichier des unités (CSV ou JSON)"), file(csv, "units.csv", "text/csv"));

    expect(await screen.findByText(/3 lignes, séparateur « ; »/)).toBeInTheDocument();
    expect(screen.getByLabelText("Code national (p-code)")).toHaveDisplayValue("code");
    expect(screen.getByLabelText("Nom (obligatoire)")).toHaveDisplayValue("nom");
    expect(screen.getByText("2 lignes prêtes à l'envoi, 1 écartée.")).toBeInTheDocument();
    expect(screen.getByText("Ligne 4 : nom manquant")).toBeInTheDocument();

    const confirm = screen.getByRole("button", { name: "Importer 2 lignes" });
    expect(confirm).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Vérifier (essai à blanc)" }));
    const dry = await screen.findByRole("region", { name: "Résultat de l'essai à blanc (rien n'est enregistré)" });
    expect(dry).toHaveTextContent(/Créées1/);
    expect(dry).toHaveTextContent(/Ignorées \(erreurs\)2/);
    expect(screen.getByText(/Ligne 3 : aucune région de code « MG11 »/)).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ dryRun: "true", rows: [{ level: "region", name: "Analamanga" }, { level: "district", name: "Tana I" }] });

    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    expect(await screen.findByText("Import terminé et journalisé.")).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.dryRun).toBeNull();
    expect(calls[1]?.rows.map((r) => r.level)).toEqual(["region", "district"]);
    expect(screen.getByRole("region", { name: "Résultat de l'import" })).toHaveTextContent(/Créées2/);
  });

  it("asks for a level when the file has no level column, and re-requires a dry run after a mapping change", async () => {
    server.use(
      http.post("*/api/ingestion/units/import", () => HttpResponse.json({ created: 1, updated: 0, unchanged: 0, aliasesAdded: 0, errors: [], dryRun: true })),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Import du référentiel");
    await userEvent.upload(
      screen.getByLabelText("Fichier des unités (CSV ou JSON)"),
      file("ADM1_PCODE,ADM1_EN\nMG11,Analamanga\n", "adm1.csv", "text/csv"),
    );
    await userEvent.selectOptions(await screen.findByLabelText("Code national (p-code)"), "ADM1_PCODE");
    await userEvent.selectOptions(screen.getByLabelText("Nom (obligatoire)"), "ADM1_EN");
    expect(screen.getByText("Choisissez un niveau ou une colonne de niveau.")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Niveau de toutes les lignes"), "region");
    await userEvent.click(screen.getByRole("button", { name: "Vérifier (essai à blanc)" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Importer 1 ligne" })).toBeEnabled());
    await userEvent.selectOptions(screen.getByLabelText("Autres noms (séparés par | ou ;)"), "ADM1_EN");
    expect(screen.getByRole("button", { name: "Importer 1 ligne" })).toBeDisabled();
  });

  it("refuses a JSON file that is not in the API format", async () => {
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Import du référentiel");
    await userEvent.upload(screen.getByLabelText("Fichier des unités (CSV ou JSON)"), file('{"items":[]}', "units.json", "application/json"));
    expect(await screen.findByText(/Le JSON doit être un tableau d'unités ou un objet \{ rows: \[\.\.\.\] \}\./)).toBeInTheDocument();
  });
});

describe("Boundaries import", () => {
  const geojson = JSON.stringify({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { ADM1_PCODE: "MG11", ADM2_PCODE: "MG1101" }, geometry: { type: "Polygon", coordinates: [[[47, -19], [48, -19], [48, -18], [47, -19]]] } },
      { type: "Feature", properties: { ADM1_PCODE: "MG99", ADM2_PCODE: "MG9999" }, geometry: { type: "Polygon", coordinates: [[[40, -19], [41, -19], [41, -18], [40, -19]]] } },
    ],
  });

  it("guesses the p-code and level, compares with the reference and sends the chunks into one set", async () => {
    const posts: { appendTo: string | null; body: { level: string; codeProperty: string; source: string; features: unknown[] } }[] = [];
    let codesLevel: string | null = null;
    server.use(
      http.get("*/api/ingestion/units/codes", ({ request }) => {
        codesLevel = new URL(request.url).searchParams.get("level");
        return HttpResponse.json({ items: CODES });
      }),
      http.post("*/api/ingestion/boundaries", async ({ request }) => {
        const appendTo = new URL(request.url).searchParams.get("appendTo");
        posts.push({ appendTo, body: (await request.json()) as never });
        return HttpResponse.json(
          { boundarySetId: "b1", attached: appendTo ? 0 : 1, unmatchedCodes: appendTo ? ["MG9999"] : [], sitesReassigned: appendTo ? 0 : 3 },
          { status: 201 },
        );
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Import du référentiel");
    expect(screen.getByText(/ogr2ogr -f GeoJSON -t_srs EPSG:4326/)).toBeInTheDocument();
    await userEvent.upload(screen.getByLabelText("Fichier GeoJSON"), file(geojson, "adm2.geojson", "application/geo+json"));

    expect(await screen.findByLabelText("Propriété contenant le code (p-code)")).toHaveDisplayValue("ADM2_PCODE");
    expect(screen.getByLabelText("Niveau des limites")).toHaveDisplayValue("District");
    expect(await screen.findByText("1 code reconnu")).toBeInTheDocument();
    expect(screen.getByText("1 code inconnu du référentiel (ignorés)")).toBeInTheDocument();
    expect(screen.getByText("1 unité de niveau District sans limite dans ce fichier")).toBeInTheDocument();
    expect(codesLevel).toBe("district");

    await userEvent.click(screen.getByRole("button", { name: "Importer les limites" }));
    expect(screen.getAllByText("Champ obligatoire.")).toHaveLength(3);
    expect(posts).toHaveLength(0);

    await userEvent.type(screen.getByLabelText("Nom du jeu de limites"), "Districts");
    await userEvent.type(screen.getByLabelText("Source"), "OCHA COD-AB");
    await userEvent.type(screen.getByLabelText("Millésime"), "2018");
    await userEvent.click(screen.getByRole("button", { name: "Importer les limites" }));

    expect(await screen.findByText("Limites importées et journalisées.")).toBeInTheDocument();
    expect(posts.map((p) => p.appendTo)).toEqual([null, "b1"]);
    expect(posts[0]?.body).toMatchObject({ level: "district", codeProperty: "ADM2_PCODE", source: "OCHA COD-AB", makeCurrent: true });
    expect(posts[0]?.body.features).toHaveLength(1);
    const result = screen.getByRole("region", { name: "Résultat de l'import" });
    expect(result).toHaveTextContent(/Unités rattachées à une limite1/);
    expect(result).toHaveTextContent(/Codes sans unité1/);
    expect(result).toHaveTextContent(/Sites dont l'unité a changé3/);
  });

  it("refuses a projected file and a file that is not GeoJSON", async () => {
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Import du référentiel");
    const projected = JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: { ADM2_PCODE: "MG1101" }, geometry: { type: "Polygon", coordinates: [[[512000, 798000], [513000, 798000], [513000, 799000], [512000, 798000]]] } }],
    });
    await userEvent.upload(screen.getByLabelText("Fichier GeoJSON"), file(projected, "laborde.geojson", "application/geo+json"));
    expect(await screen.findByText(/le fichier est dans un système projeté/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importer les limites" })).toBeDisabled();

    await userEvent.upload(screen.getByLabelText("Fichier GeoJSON"), file('{"type":"Feature"}', "bad.geojson", "application/geo+json"));
    expect(await screen.findByText("Le fichier n'est pas une FeatureCollection GeoJSON.")).toBeInTheDocument();
  });
});

describe("Sites", () => {
  it("creates a site from the dialog, with a decimal comma and automatic attachment", async () => {
    let body: unknown;
    server.use(
      http.post("*/api/ingestion/sites", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...SITE, id: "s2", code: "S-2" }, { status: 201 });
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Sites de suivi");
    await screen.findByText("Port de Mahajanga");
    await userEvent.click(screen.getByRole("button", { name: "Ajouter un site" }));
    const dialog = screen.getByRole("dialog", { name: "Nouveau site de suivi" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    expect(within(dialog).getByText("Vérifiez les champs signalés.")).toBeInTheDocument();
    expect(body).toBeUndefined();

    await userEvent.type(within(dialog).getByLabelText("Code"), "S-2");
    await userEvent.type(within(dialog).getByLabelText("Nom"), "Gare routière");
    await userEvent.selectOptions(within(dialog).getByLabelText("Type"), "flow_monitoring_point");
    await userEvent.type(within(dialog).getByLabelText("Latitude"), "-18,91");
    await userEvent.type(within(dialog).getByLabelText("Longitude"), "47.52");
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(body).toEqual({ code: "S-2", name: "Gare routière", type: "flow_monitoring_point", latitude: -18.91, longitude: 47.52 }));
    expect(await screen.findByText("Site enregistré et journalisé")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("edits only the changed fields and shows a duplicate code clearly", async () => {
    let patch: unknown;
    server.use(
      http.patch("*/api/ingestion/sites/s1", async ({ request }) => {
        patch = await request.json();
        return HttpResponse.json({ ...SITE, name: "Port", active: false });
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Sites de suivi");
    await userEvent.click(await screen.findByRole("button", { name: "Modifier le site Port de Mahajanga" }));
    const dialog = screen.getByRole("dialog", { name: "Modifier le site S-1" });
    expect(within(dialog).getByLabelText("Code")).toHaveAttribute("readonly");
    await userEvent.clear(within(dialog).getByLabelText("Nom"));
    await userEvent.type(within(dialog).getByLabelText("Nom"), "Port");
    await userEvent.click(within(dialog).getByLabelText("Site actif"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(patch).toEqual({ name: "Port", active: false }));
  });

  it("imports a CSV: creates new codes, updates known ones, and reports the rest", async () => {
    let created: unknown;
    let patched: unknown;
    server.use(
      http.post("*/api/ingestion/sites", async ({ request }) => {
        created = await request.json();
        return HttpResponse.json({ ...SITE, id: "s2" }, { status: 201 });
      }),
      http.patch("*/api/ingestion/sites/s1", async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json(SITE);
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    await openTab("Sites de suivi");
    const csv = [
      "code;nom;type;latitude;longitude;code unite",
      "S-1;Port renommé;point_of_entry;-15,7;46,3;",
      "S-2;Gare;Point de suivi des flux;-18,9;47,5;MG1101",
      "S-3;Aéroport;airport;-18,8;47,4;",
    ].join("\n");
    await userEvent.upload(screen.getByLabelText("Fichier des sites (CSV)"), file(csv, "sites.csv", "text/csv"));
    const plan = await screen.findByRole("region", { name: "Ce que l'import fera" });
    expect(plan).toHaveTextContent(/À créer1/);
    expect(plan).toHaveTextContent(/À mettre à jour1/);
    expect(plan).toHaveTextContent(/Ignorées \(erreurs\)1/);
    expect(screen.getByText("Ligne 4 : type de site inconnu « airport »")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Appliquer 2 modifications" }));
    expect(await screen.findByText("Sites importés et journalisés.")).toBeInTheDocument();
    expect(patched).toEqual({ name: "Port renommé" });
    expect(created).toEqual({ code: "S-2", name: "Gare", type: "flow_monitoring_point", latitude: -18.9, longitude: 47.5, unitId: "u1" });
  });
});

describe("geoImport messages", () => {
  const flat = (value: unknown, prefix = ""): Record<string, string> =>
    typeof value === "string"
      ? { [prefix]: value }
      : Object.entries(value as Record<string, unknown>).reduce((acc, [k, v]) => ({ ...acc, ...flat(v, prefix ? `${prefix}.${k}` : k) }), {});
  const fr = flat(adminFr.adm.geoImport);
  const en = flat(adminEn.adm.geoImport);

  it("define the same keys in French and English, none empty, with the same placeholders", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    expect(Object.values({ ...fr, ...en }).every((v) => v.trim() !== "")).toBe(true);
    const names = (s: string) => [...new Set(Array.from(s.matchAll(/\{(\w+)/g), (m) => m[1]).filter((n) => n !== "one" && n !== "other"))].sort();
    for (const key of Object.keys(fr)) expect(names(fr[key] as string), key).toEqual(names(en[key] as string));
  });
});
