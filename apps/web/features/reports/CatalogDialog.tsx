"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import type { ReportLocale } from "@mdp/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { isApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { fetchCatalog, sampleTemplateUrl, uploadTemplate, validateTemplate } from "./api";

/** Office files a template can be: Word, Excel, PowerPoint (macro-enabled files are refused by the server). */
const TEMPLATE_ACCEPT = [
  ".docx",
  ".xlsx",
  ".pptx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
].join(",");

/** Administrator only: deposits a checked file as a template (a new upload under an existing name is its next version). */
function UploadTemplate({ fileId }: { fileId: string }) {
  const t = useTranslations("rep.catalog.upload");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: () => uploadTemplate(file as File, name.trim() || (file as File).name.replace(/\.[^.]+$/, "")),
    onSuccess: async () => {
      setFile(null);
      await queryClient.invalidateQueries({ queryKey: ["reports", "templates"] });
    },
  });
  return (
    <section className="rep-cat-check" aria-labelledby={`${fileId}-upload-title`}>
      <h3 id={`${fileId}-upload-title`} className="rep-lbl">
        {t("title")}
      </h3>
      <p className="tiny">{t("help")}</p>
      <TextField label={t("name")} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
      <label className="ui-label" htmlFor={`${fileId}-upload`}>
        {t("file")}
      </label>
      <input id={`${fileId}-upload`} type="file" className="ui-input" accept={TEMPLATE_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <Button size="sm" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
        {t("submit")}
      </Button>
      <div role="status" aria-live="polite">
        {upload.isPending ? <p className="small">{t("running")}</p> : null}
        {upload.data ? <p className="small">{t("done", { name: upload.data.name, version: upload.data.version, format: upload.data.format, issues: upload.data.issues.length })}</p> : null}
      </div>
      {upload.isError ? <FormError>{t("failed", { reason: isApiError(upload.error) ? upload.error.message : tc("error") })}</FormError> : null}
    </section>
  );
}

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
 * `locale` is the language of the deliverables chosen on the screen (ADR-0030): descriptions and sample files follow it.
 */
export function CatalogDialog({ projectId, locale, onClose }: { projectId: string; locale: ReportLocale; onClose: () => void }) {
  const t = useTranslations("rep.catalog");
  const tc = useTranslations("common");
  const fileId = useId();
  const isAdmin = useCan("settings:manage");
  const catalog = useQuery({ queryKey: ["reports", "catalog", projectId, locale], queryFn: ({ signal }) => fetchCatalog(projectId, locale, signal) });
  const check = useMutation({ mutationFn: (file: File) => validateTemplate(projectId, file, locale) });

  return (
    <Dialog title={t("title")} onClose={onClose}>
      <p className="small">{t("intro")}</p>
      <p className="rep-cat-sample">
        <a className="ui-btn" data-size="sm" href={sampleTemplateUrl(projectId, locale)} aria-describedby={`${fileId}-sample`}>
          {t("sample")}
        </a>
        <a className="ui-btn" data-size="sm" href={sampleTemplateUrl(projectId, locale, "pptx")} aria-describedby={`${fileId}-sample-pptx`}>
          {t("samplePptx")}
        </a>
        <span id={`${fileId}-sample`} className="tiny">
          {t("sampleHelp")}
        </span>
        <span id={`${fileId}-sample-pptx`} className="tiny">
          {t("samplePptxHelp")}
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
          accept={TEMPLATE_ACCEPT}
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
      {isAdmin ? <UploadTemplate fileId={fileId} /> : null}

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
