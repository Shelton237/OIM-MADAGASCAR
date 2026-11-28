"use client";

import { Fragment, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery } from "@tanstack/react-query";
import { accessibleProjectIds } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { fetchProjectList } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { applyIndicatorPack, fetchIndicatorPacks, type LocalizedLabel, type PackResult, type PackStatus } from "./packs";

/**
 * Creates the indicators of a project from a pack (ready-made set for a family of questionnaires). The server
 * recognises the forms of the project from their questionnaire; when several match a role, the form is chosen here.
 * Applying only adds: what exists is kept, and what could not be created is listed with its reason.
 */
export function IndicatorPackCard() {
  const t = useTranslations("adm.packs");
  const te = useTranslations("adm.errors");
  const locale = useLocale();
  const { notify } = useToast();
  const { user } = useSession();
  const updatable = accessibleProjectIds(user, "project:update");
  const [projectId, setProjectId] = useState("");
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [result, setResult] = useState<PackResult | null>(null);

  const projects = useQuery({ queryKey: ["context", "projects"], queryFn: ({ signal }) => fetchProjectList(signal) });
  const options = (projects.data?.items ?? []).filter((p) => updatable === "all" || updatable.includes(p.id));
  const packs = useQuery({
    queryKey: ["admin", "indicator-packs", projectId],
    queryFn: ({ signal }) => fetchIndicatorPacks(projectId, signal),
    enabled: projectId !== "",
  });
  const apply = useMutation({
    mutationFn: applyIndicatorPack,
    onSuccess: (r) => {
      setResult(r);
      notify(t("done", { count: r.created.length }));
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (options.length === 0) return null;
  const text = (l: LocalizedLabel) => (locale.startsWith("en") ? (l.en ?? l.fr) : l.fr);
  const pick = (project: string) => {
    setProjectId(project);
    setChosen({});
    setResult(null);
  };

  /** Form used for a role: the one chosen here, else the only candidate. */
  const formOf = (pack: PackStatus, role: string) => {
    const candidates = pack.roles.find((r) => r.role === role)?.candidates ?? [];
    return candidates.find((c) => c.formId === chosen[`${pack.key}:${role}`]) ?? (candidates.length === 1 ? candidates[0] : undefined);
  };

  return (
    <section className="ui-card kobo-import" aria-labelledby="packs-title">
      <h2 id="packs-title" className="kobo-import-title">
        {t("title")}
      </h2>
      <p className="small">{t("help")}</p>
      <label className="ui-field">
        <span className="ui-label">{t("project")}</span>
        <select className="ui-input" value={projectId} onChange={(e) => pick(e.target.value)}>
          <option value="">{t("chooseProject")}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {projectId === "" ? null : packs.isPending ? (
        <LoadingState />
      ) : packs.isError ? (
        <ErrorState message={adminErrorMessage(te, packs.error)} onRetry={() => packs.refetch()} />
      ) : (
        packs.data.items.map((pack) => {
          const forms = pack.roles.map((r) => ({ role: r.role, form: formOf(pack, r.role), candidates: r.candidates.length }));
          const offline = forms.some((f) => f.form?.offline);
          const ambiguous = forms.some((f) => f.candidates > 1 && !f.form);
          const none = forms.every((f) => f.candidates === 0);
          return (
            <div key={pack.key} className="kobo-import">
              <h3 className="kobo-import-sub">{text(pack.label)}</h3>
              <dl className="adm-kv">
                {pack.roles.map((r) => (
                  <Fragment key={r.role}>
                    <dt>{text(r.label)}</dt>
                    <dd>
                      {r.candidates.length === 0 ? (
                        t("noForm")
                      ) : r.candidates.length === 1 ? (
                        <>
                          {r.candidates[0]?.name}
                          {r.candidates[0]?.offline ? (
                            <>
                              {" "}
                              <StatusTag tone="warning">{t("offline")}</StatusTag>
                            </>
                          ) : null}
                        </>
                      ) : (
                        <select
                          className="ui-input"
                          aria-label={t("formFor", { role: text(r.label) })}
                          value={chosen[`${pack.key}:${r.role}`] ?? ""}
                          onChange={(e) => setChosen({ ...chosen, [`${pack.key}:${r.role}`]: e.target.value })}
                        >
                          <option value="">{t("chooseForm")}</option>
                          {r.candidates.map((c) => (
                            <option key={c.formId} value={c.formId}>
                              {c.offline ? t("offlineOption", { form: c.name }) : c.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </dd>
                  </Fragment>
                ))}
              </dl>
              {none ? <p className="small">{t("noneHelp")}</p> : offline ? <p className="small">{t("offlineHelp")}</p> : ambiguous ? <p className="small">{t("ambiguousHelp")}</p> : null}
              <div>
                <Button
                  disabled={none || offline || ambiguous || apply.isPending}
                  aria-busy={apply.isPending}
                  onClick={() =>
                    apply.mutate({
                      projectId,
                      pack: pack.key,
                      forms: Object.fromEntries(forms.flatMap((f) => (f.form ? [[f.role, f.form.formId] as const] : []))),
                    })
                  }
                >
                  {t("apply", { count: pack.indicators })}
                </Button>
              </div>
            </div>
          );
        })
      )}
      {result ? (
        <div role="status" aria-live="polite" className="kobo-import">
          <h3 className="kobo-import-sub">{t("resultTitle")}</h3>
          <ul className="kobo-import-lists">
            <li>{t("created", { count: result.created.length })}</li>
            <li>{t("existing", { count: result.existing.length })}</li>
            <li>{t("skipped", { count: result.skipped.length })}</li>
          </ul>
          {result.skipped.length ? (
            <ul className="kobo-import-lists">
              {result.skipped.map((s) => (
                <li key={s.code} className="small">
                  <code>{s.code}</code> - {s.reason === "form" ? t("reason.form") : t("reason.questions", { names: (s.missing ?? []).join(", ") })}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="small">{result.created.length ? t("computeHelp") : t("nothingHelp")}</p>
        </div>
      ) : null}
    </section>
  );
}
