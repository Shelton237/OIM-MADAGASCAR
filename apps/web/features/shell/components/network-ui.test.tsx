import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { apiFetch, NetworkError, TimeoutError } from "../lib/api";
import { wireOnlineManager } from "../lib/network";
import { ErrorState, LoadingState } from "../ui/States";
import { NoProjectState } from "./NoProjectState";
import { OfflineBanner } from "./OfflineBanner";

afterEach(() => {
  act(() => onlineManager.setOnline(true));
  delete (window.navigator as unknown as { onLine?: boolean }).onLine;
});

describe("ErrorState", () => {
  it("offers Réessayer and calls the retry", async () => {
    const onRetry = vi.fn();
    renderWithProviders(<ErrorState message="Impossible de charger le tableau" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Impossible de charger le tableau");
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("explains a time limit and a lost connection in words, in both languages", () => {
    const { unmount } = renderWithProviders(<ErrorState error={new TimeoutError(20_000)} onRetry={() => undefined} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Le serveur met trop de temps à répondre");
    unmount();
    renderWithProviders(<ErrorState error={new NetworkError(true)} onRetry={() => undefined} />, { locale: "en" });
    expect(screen.getByRole("alert")).toHaveTextContent("You are offline.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("draws no retry button when none is given (missing rights)", () => {
    renderWithProviders(<ErrorState message="Accès refusé" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("LoadingState", () => {
  it("announces loading at once but draws the skeleton only after the delay", async () => {
    renderWithProviders(<LoadingState delayMs={60} />);
    // The toast region of the providers is a status too: pick the busy one.
    const status = screen.getAllByRole("status").find((el) => el.getAttribute("aria-busy") === "true") as HTMLElement;
    expect(status).toHaveTextContent("Chargement…");
    expect(status).toHaveAttribute("data-skeleton", "pending");
    await waitFor(() => expect(status).toHaveAttribute("data-skeleton", "shown"));
  });

  it("says that a long load is still running", async () => {
    renderWithProviders(<LoadingState slowAfterMs={60} />);
    expect(screen.queryByText("Toujours en cours… la connexion semble lente.")).not.toBeInTheDocument();
    expect(await screen.findByText("Toujours en cours… la connexion semble lente.")).toBeInTheDocument();
  });
});

function Probe() {
  const q = useQuery({ queryKey: ["probe"], queryFn: ({ signal }) => apiFetch<{ n: number }>("/probe", { signal }) });
  return <p>{q.isError ? "failed" : q.data ? `value ${q.data.n}` : "pending"}</p>;
}

describe("OfflineBanner", () => {
  it("shows the offline banner while offline and refetches failed queries on reconnection", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/core/probe", () => {
        calls += 1;
        return calls === 1 ? HttpResponse.error() : HttpResponse.json({ n: 2 });
      }),
    );
    renderWithProviders(
      <>
        <OfflineBanner />
        <Probe />
      </>,
    );
    expect(await screen.findByText("failed")).toBeInTheDocument();
    expect(screen.queryByTestId("offline-banner")).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(false));
    expect(screen.getByTestId("offline-banner")).toHaveTextContent("Hors connexion. Les données affichées peuvent être anciennes");

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.queryByTestId("offline-banner")).not.toBeInTheDocument());
    expect(await screen.findByText("value 2")).toBeInTheDocument();
    expect(screen.getByText("Connexion rétablie : actualisation des données.")).toBeInTheDocument();
  });

  it("follows the browser's online and offline events once wired", () => {
    wireOnlineManager();
    renderWithProviders(<OfflineBanner />);
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByTestId("offline-banner")).toBeInTheDocument();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.queryByTestId("offline-banner")).not.toBeInTheDocument();
  });
});

describe("NoProjectState", () => {
  it("offers an administrator to create the first project", () => {
    renderWithProviders(<NoProjectState />, { user: ADMIN });
    expect(screen.getByText(/Aucun projet n'existe encore/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Créer un projet" })).toHaveAttribute("href", "/admin?create=project");
  });

  it("explains to an analyst why nothing shows, without a dead-end action", () => {
    renderWithProviders(<NoProjectState />, { user: { ...ANALYST, memberships: [] } });
    expect(screen.getByText(/Aucun projet ne vous est encore attribué/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/Contactez un administrateur/)).not.toBeInTheDocument();
  });
});
