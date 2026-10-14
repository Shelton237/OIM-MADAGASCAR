"use client";

import { useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery } from "@tanstack/react-query";
import { isApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { fetchCatalog, sampleTemplateUrl, validateTemplate } from "./api";

function CopySnippet({ snippet, tag }: { snippet: string; tag: string }) {
  const t = useTranslations("rep.catalog");
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <span className="rep-cat-copy">
      <Button size="sm" onClick={copy} aria-label={t("copyLabel", { tag })}>
        {t("copy")}
      </Button>
      <span role="status" className="tiny">
        {state === "copied" ? t("copied") : state === "failed" ? t("copyFailed") : ""}
      </span>
    </span>
  );
}

/**
 * Fields a template can use for the project (catalogue with copy buttons), the sample template holding all of them,
 * and a dry-run check of a template file before an administrator uploads it. Nothing here stores anything.
 */
export function CatalogDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useTranslations("rep.catalog");
  const tc = useTranslations("common");
  const locale = useLocale() === "en" ? "en" : "fr";
  const fileId = useId();
  const catalog = useQuery({ queryKey: ["reports", "catalog", projectId, locale], queryFn: ({ signal }) => fetchCatalog(projectId, locale, signal) });
  const check = useMutation({ mutationFn: (file: File) => validateTemplate(projectId, file, locale) });

  return (
    <Dialog title={t("title")} onClose={onClose}>
      <p className="small">{t("intro")}</p>
      <p className="rep-cat-sample">
        <a className="ui-btn" data-size="sm" href={sampleTemplateUrl(projectId, locale)} aria-describedby={`${fileId}-sample`}>
          {t("sample")}
        </a>
        <span id={`${fileId}-sample`} className="tiny">
          {t("sampleHelp")}
        </span>
      </p>

      <section className="rep-cat-check" aria-labelledby={`${fileId}-title`}>
        <h3 id={`${fileId}-title`} className="rep-lbl">
          {t("check.title")}
        </h3>
        <p className="tiny">{t("check.help")}</p>
        <label className="ui-label" htmlFor={fileId}>
          {t("check.file")}
        </label>
        <input
          id={fileId}
          type="file"
          className="ui-input"
          accept=".docx,.xlsx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) check.mutate(file);
          }}
        />
        <div role="status" aria-live="polite">
          {check.isPending ? <p className="small">{t("check.running")}</p> : null}
          {check.data?.ok ? <p className="small">{t("check.ok", { count: check.data.placeholders.length })}</p> : null}
          {check.data && !check.data.ok ? (
            <>
              <p className="small">{t("check.issues", { count: check.data.issues.length })}</p>
              <ul className="rep-cat-issues">
                {check.data.issues.map((i) => (
                  <li key={`${i.name}|${i.reason}`}>
                    <code>{`{${i.name}}`}</code> : {t(`check.reasons.${i.reason}`)}
                    {i.detail ? ` (${i.detail})` : ""}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
        {check.isError ? <FormError>{t("check.failed", { reason: isApiError(check.error) ? check.error.message : tc("error") })}</FormError> : null}
      </section>

      {catalog.isPending ? (
        <LoadingState rows={3} />
      ) : catalog.isError ? (
        <ErrorState message={t("error")} onRetry={() => catalog.refetch()} />
      ) : (
        <>
          {!catalog.data.indicatorsKnown ? <Banner tone="info">{t("noIndicators")}</Banner> : null}
          {catalog.data.groups
            .filter((g) => g.items.length)
            .map((g) => (
              <section key={g.key} className="rep-cat-group" aria-labelledby={`${fileId}-${g.key}`}>
                <h3 id={`${fileId}-${g.key}`} className="rep-lbl">
                  {t(`groups.${g.key}`)}
                </h3>
                <ul className="rep-cat-list">
                  {g.items.map((it) => (
                    <li key={`${g.key}-${it.tag}`}>
                      <span className="rep-cat-label">{it.label}</span>
                      <code className="rep-cat-code">{it.snippet}</code>
                      <CopySnippet snippet={it.snippet} tag={it.tag} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </>
      )}
    </Dialog>
  );
}
