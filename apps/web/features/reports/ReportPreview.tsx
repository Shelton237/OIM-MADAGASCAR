"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { useToast } from "@/features/shell/ui/Toast";
import { BarList, LineChart } from "./LineChart";
import { fetchPreview, reviewAiDraft, saveManualSection, type DraftReview, type PreviewBlock } from "./api";
import { InfoGlyph } from "@/features/shell/ui/Glyph";
import { Banner } from "@/features/shell/ui/Tags";

function Block({ block }: { block: PreviewBlock }) {
  if (block.type === "text") {
    return (
      <p>
        {block.parts.map((p, i) =>
          p.computed ? (
            <mark key={i} title={p.source}>
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </p>
    );
  }
  if (block.type === "heading") return <h3 className="rep-page-title">{block.text}</h3>;
  if (block.type === "figure") {
    const label = `${block.alt}. ${block.summary}`;
    return (
      <figure className="rep-figure">
        <figcaption className="rep-fig">{block.caption}</figcaption>
        {block.kind === "line" ? <LineChart series={block.series} label={label} /> : <BarList bars={block.bars} label={label} />}
        <p className="sr-only">{block.summary}</p>
      </figure>
    );
  }
  return null;
}

function ManualEditor({ reportId, section, initial, savedAt }: { reportId: string; section: string; initial: string; savedAt: string | null }) {
  const t = useTranslations("rep.manual");
  const format = useFormatter();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState<string | null>(savedAt);
  const save = useMutation({ mutationFn: (body: string) => saveManualSection(reportId, section, body), onSuccess: (r) => setSaved(r.savedAt) });

  // Draft saved automatically shortly after typing stops.
  useEffect(() => {
    if (value === initial) return;
    const id = window.setTimeout(() => save.mutate(value), 1200);
    return () => window.clearTimeout(id);
  }, [value]);

  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={`manual-${section}`}>
        {t("label")}
      </label>
      <textarea id={`manual-${section}`} className="ui-input val-textarea" rows={8} value={value} placeholder={t("placeholder")} onChange={(e) => setValue(e.target.value)} />
      <span className="ui-help" aria-live="polite">
        {save.isError ? t("failed") : saved ? t("saved", { time: format.dateTime(new Date(saved), { timeStyle: "short" }) }) : ""}
      </span>
    </div>
  );
}

/** Indicative preview of one section (R-RP-3). Values computed by the platform are marked; AI text is marked as a draft. */
export function ReportPreview({
  reportId,
  section,
  title,
  provisional,
  page,
  total,
}: {
  reportId: string;
  section: string;
  title: string;
  provisional: boolean;
  page: number;
  total: number;
}) {
  const t = useTranslations("rep");
  const tc = useTranslations("common");
  const format = useFormatter();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [confirmAccept, setConfirmAccept] = useState(false);

  const preview = useQuery({ queryKey: ["reports", "preview", reportId, section], queryFn: ({ signal }) => fetchPreview(reportId, section, signal) });
  const review = useMutation({
    mutationFn: (body: DraftReview) => reviewAiDraft(reportId, section, body),
    onSuccess: async () => {
      setEditing(false);
      setConfirmAccept(false);
      notify(t("ai.reviewed"));
      await queryClient.invalidateQueries({ queryKey: ["reports"] });
    },
    onError: () => notify(t("ai.reviewFailed"), "error"),
  });

  // Numbers of the draft absent from the payload sent: shown, and accepting them needs an explicit confirmation.
  const unverified = preview.data?.aiDraft?.checks?.unverifiedNumbers ?? [];
  const unverifiedList = unverified.join(", ");

  // Basis of the figures: which batches the preview reads and how many submissions they hold for the period.
  const allBatches = provisional || Boolean(preview.data?.dataState?.provisional ?? preview.data?.provisional);
  const count = preview.data?.dataState?.submissions;
  const basis =
    typeof count === "number"
      ? allBatches
        ? t("preview.basisAllCount", { count })
        : t("preview.basisValidatedCount", { count })
      : allBatches
        ? t("preview.basisAll")
        : t("preview.basisValidated");

  return (
    <section className="rep-page" role="region" aria-label={t("preview.aria", { title })} aria-live="polite">
      <header className="rep-page-hd">
        <span>{preview.data?.runningTitle ?? t("preview.running")}</span>
        <span>{preview.data?.footer ?? t("preview.page", { current: page, total })}</span>
      </header>
      {preview.data?.blocks.some((b) => b.type === "heading") ? null : <h3 className="rep-page-title">{title}</h3>}
      {preview.data ? <p className="small rep-basis">{basis}</p> : null}
      {provisional || preview.data?.provisional ? <p className="rep-watermark">{t("preview.watermark")}</p> : null}
      {preview.isPending ? (
        <LoadingState rows={4} />
      ) : preview.isError ? (
        <ErrorState message={t("preview.error")} onRetry={() => preview.refetch()} />
      ) : (
        <>
          {preview.data.blocks.length === 0 ? <p className="small">{t("section.noData")}</p> : null}
          {preview.data.blocks.map((b, i) =>
            b.type === "manual" ? <ManualEditor key={i} reportId={reportId} section={section} initial={b.body} savedAt={b.savedAt} /> : <Block key={i} block={b} />,
          )}
          {preview.data.aiDraft && preview.data.aiDraft.status !== "rejected" ? (
            <div className="rep-ai-draft">
              <p>
                <span className="ui-tag" data-tone="info">
                  <InfoGlyph size={12} />
                  {preview.data.aiDraft.status === "pending" ? t("ai.draftTag") : t("ai.draftTagReviewed")}
                </span>{" "}
                <span className="tiny">
                  {preview.data.aiDraft.model} · {format.dateTime(new Date(preview.data.aiDraft.generatedAt), { dateStyle: "short", timeStyle: "short" })}
                </span>
              </p>
              {unverified.length > 0 ? (
                <Banner tone="warning">
                  <strong id={`ai-unverified-${section}`} data-testid="ai-unverified">{t("ai.checkTitle", { numbers: unverifiedList })}</strong> <span className="small">{t("ai.checkHelp")}</span>
                </Banner>
              ) : null}
              {editing ? (
                <div className="ui-field">
                  <label className="ui-label" htmlFor={`ai-edit-${section}`}>
                    {t("ai.editLabel")}
                  </label>
                  <textarea id={`ai-edit-${section}`} className="ui-input val-textarea" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
                  <div className="rep-toolbar">
                    <Button size="sm" variant="primary" disabled={!text.trim() || review.isPending} onClick={() => review.mutate({ action: "edit", text })}>
                      {tc("save")}
                    </Button>
                    <Button size="sm" onClick={() => setEditing(false)}>
                      {tc("cancel")}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="val-body">{preview.data.aiDraft.text}</p>
                  <div className="rep-toolbar">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={review.isPending}
                      aria-describedby={unverified.length > 0 ? `ai-unverified-${section}` : undefined}
                      onClick={() => (unverified.length > 0 ? setConfirmAccept(true) : review.mutate({ action: "accept" }))}
                    >
                      {t("ai.accept")}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setText(preview.data.aiDraft?.text ?? "");
                        setEditing(true);
                      }}
                    >
                      {t("ai.edit")}
                    </Button>
                    <Button size="sm" variant="danger" disabled={review.isPending} onClick={() => review.mutate({ action: "reject" })}>
                      {t("ai.reject")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ) : null}
        </>
      )}
      {confirmAccept ? (
        <ConfirmDialog
          title={t("ai.confirmUnverifiedTitle")}
          confirmLabel={t("ai.confirmUnverified")}
          busy={review.isPending}
          error={review.isError ? t("ai.reviewFailed") : null}
          onCancel={() => setConfirmAccept(false)}
          onConfirm={() => review.mutate({ action: "accept" })}
        >
          <p>{t("ai.confirmUnverifiedBody", { numbers: unverifiedList })}</p>
        </ConfirmDialog>
      ) : null}
      <p className="tiny rep-note-print">{t("preview.legend")}</p>
      <p className="tiny rep-note-print">{t("preview.approx")}</p>
    </section>
  );
}
