"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { Tabs } from "@/features/shell/ui/Tabs";
import { useToast } from "@/features/shell/ui/Toast";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { adminErrorMessage } from "../errors";
import { fetchQuarantine, fetchUnits, resolveQuarantine, searchUnits, type QuarantineItem } from "../kobo/api";
import { CoveragePanel } from "./CoveragePanel";
import { ReferenceImport } from "./ReferenceImport";
import { SitesPanel } from "./SitesPanel";
import "./geo-import.css";

/** Unit picker with search on the reference (not a short fixed list), ranked suggestions first (06-administration.md 5.2). */
function ResolveRow({ item, alias }: { item: QuarantineItem; alias: boolean }) {
  const t = useTranslations("adm.geo");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const listId = useId();
  const [text, setText] = useState("");
  const [unitId, setUnitId] = useState("");
  const [term, setTerm] = useState("");

  useEffect(() => {
    const id = window.setTimeout(() => setTerm(text.trim()), 250);
    return () => window.clearTimeout(id);
  }, [text]);

  const found = useQuery({ queryKey: ["admin", "geo", "search", term], queryFn: ({ signal }) => searchUnits(term, signal), enabled: term.length >= 2 });
  const options = [
    ...(item.suggestions ?? []).map((s) => ({ id: s.unitId, name: s.name })),
    ...(found.data?.items ?? []).map((u) => ({ id: u.id, name: u.parentName ? `${u.name} (${u.parentName})` : u.name })),
  ].filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i);

  const save = useMutation({
    mutationFn: () => resolveQuarantine(item.id, { unitId, createAlias: alias }),
    onSuccess: async (r) => {
      notify(t("reintegrated", { count: r.reintegrated }));
      await queryClient.invalidateQueries({ queryKey: ["admin", "geo"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  return (
    <tr>
      <td>
        <strong>{item.label}</strong>
      </td>
      <td className="num">{item.occurrences}</td>
      <td>
        <div className="adm-inline-form">
          <div className="ui-field">
            <label className="ui-label" htmlFor={`${listId}-in`}>
              {t("unitFor", { label: item.label })}
            </label>
            <input
              id={`${listId}-in`}
              className="ui-input"
              list={listId}
              value={text}
              placeholder={t("search")}
              autoComplete="off"
              onChange={(e) => {
                setText(e.target.value);
                const match = options.find((o) => o.name === e.target.value);
                setUnitId(match ? match.id : "");
              }}
            />
            <datalist id={listId}>
              {options.map((o) => (
                <option key={o.id} value={o.name} />
              ))}
            </datalist>
          </div>
          <Button size="sm" variant="primary" disabled={!unitId || save.isPending} aria-label={t("saveFor", { label: item.label })} onClick={() => save.mutate()}>
            {t("saveMapping")}
          </Button>
        </div>
      </td>
      <td>
        <StatusTag tone="warning">{t("unresolved")}</StatusTag>
      </td>
    </tr>
  );
}

function Quarantine() {
  const t = useTranslations("adm.geo");
  const te = useTranslations("adm.errors");
  const [alias, setAlias] = useState(true);
  const list = useQuery({ queryKey: ["admin", "geo", "quarantine"], queryFn: ({ signal }) => fetchQuarantine("open", signal) });

  if (list.isPending) return <LoadingState />;
  if (list.isError) return <ErrorState message={adminErrorMessage(te, list.error)} onRetry={() => list.refetch()} />;
  if (list.data.items.length === 0) return <EmptyState>{t("empty")}</EmptyState>;
  return (
    <>
      <p className="small">{t("help")}</p>
      <CheckField label={t("alias")} checked={alias} onChange={(e) => setAlias(e.target.checked)} />
      <p role="status" className="small">
        {t("toResolve", { count: list.data.total })}
      </p>
      <div className="ui-tablewrap">
        <table className="ui-table">
          <caption className="sr-only">{t("title")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("col.label")}</th>
              <th scope="col">{t("col.occurrences")}</th>
              <th scope="col">{t("col.unit")}</th>
              <th scope="col">{t("col.state")}</th>
            </tr>
          </thead>
          <tbody>
            {(list.data.items ?? []).map((i) => (
              <ResolveRow key={i.id} item={i} alias={alias} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Reference() {
  const t = useTranslations("adm.geo");
  const te = useTranslations("adm.errors");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const PAGE = 50;
  useEffect(() => {
    const id = window.setTimeout(() => {
      setTerm(q.trim());
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(id);
  }, [q]);
  const units = useQuery({
    queryKey: ["admin", "geo", "units", term, offset],
    queryFn: ({ signal }) => fetchUnits({ q: term || undefined, limit: PAGE, offset }, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <TextField label={t("filterUnits")} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      {units.data?.boundary ? <p className="small">{t("boundaries", { source: units.data.boundary.source, vintage: units.data.boundary.vintage })}</p> : null}
      {units.isPending ? (
        <LoadingState />
      ) : units.isError ? (
        <ErrorState message={adminErrorMessage(te, units.error)} onRetry={() => units.refetch()} />
      ) : units.data.items.length === 0 ? (
        <EmptyState>{t("noUnits")}</EmptyState>
      ) : (
        <>
          <div className="ui-tablewrap">
            <table className="ui-table">
              <caption className="sr-only">{t("reference")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("col.name")}</th>
                  <th scope="col">{t("col.level")}</th>
                  <th scope="col">{t("col.nationalCode")}</th>
                  <th scope="col" className="hide-narrow">
                    {t("col.iomCode")}
                  </th>
                  <th scope="col" className="hide-narrow">
                    {t("col.dhis2")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {(units.data.items ?? []).map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      {u.parentName ? <span className="tiny"> · {u.parentName}</span> : null}
                    </td>
                    <td>{t(`level.${u.level}`)}</td>
                    <td>{u.nationalCode ?? "-"}</td>
                    <td className="hide-narrow">{u.iomCode ?? "-"}</td>
                    <td className="hide-narrow">{u.dhis2OrgUnitId ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="adm-pager" aria-label={t("pagination")}>
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              {t("previous")}
            </Button>
            <Button size="sm" disabled={offset + units.data.items.length >= units.data.total} onClick={() => setOffset(offset + PAGE)}>
              {t("next")}
            </Button>
          </nav>
        </>
      )}
    </>
  );
}

type GeoTab = "quarantine" | "reference" | "coverage" | "sites" | "import";

/**
 * Geographic reference and unresolved places in quarantine (R-GEO-1 to R-GEO-4). Coverage and sites are readable by
 * everyone with access to the section; imports and site edition need `connector:manage`, as the API requires.
 */
export function GeoPage() {
  const t = useTranslations("adm.geo");
  const ti = useTranslations("adm.geoImport");
  const canManage = useCan("connector:manage");
  const [tab, setTab] = useState<GeoTab>("quarantine");
  const tabs: { id: GeoTab; label: string }[] = [
    { id: "quarantine", label: t("quarantine") },
    { id: "reference", label: t("reference") },
    { id: "coverage", label: ti("tabs.coverage") },
    { id: "sites", label: ti("tabs.sites") },
    ...(canManage ? [{ id: "import" as const, label: ti("tabs.import") }] : []),
  ];
  return (
    <section aria-labelledby="geo-title">
      <h1 id="geo-title">{t("title")}</h1>
      <Tabs label={t("tabs")} value={tab} onChange={setTab} tabs={tabs}>
        {tab === "quarantine" ? (
          <Quarantine />
        ) : tab === "reference" ? (
          <Reference />
        ) : tab === "coverage" ? (
          <CoveragePanel />
        ) : tab === "sites" ? (
          <SitesPanel canManage={canManage} />
        ) : canManage ? (
          <ReferenceImport />
        ) : null}
      </Tabs>
    </section>
  );
}
