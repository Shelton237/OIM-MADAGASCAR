"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { FormError, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { confirmAck, peekAck } from "./api";
import "./notifications.css";

const LINK_ERRORS = ["invalid_link", "link_expired", "link_used", "other_user"] as const;

/**
 * Landing page of an acknowledgement link (/a/<token>, ADR-0021). Opening the link never acknowledges anything (mail
 * scanners and previews open links): the logged-in user confirms with a button. Then the alert opens in the app.
 */
export function AckConfirm({ token }: { token: string }) {
  const t = useTranslations("shell.notif.ack");
  const [note, setNote] = useState("");
  const peek = useQuery({ queryKey: ["ack", token], queryFn: ({ signal }) => peekAck(token, signal), retry: false });
  const confirm = useMutation({ mutationFn: () => confirmAck(token, note.trim() || undefined) });

  const reason = (e: unknown) => {
    const code = e instanceof ApiError ? e.message : "";
    return (LINK_ERRORS as readonly string[]).includes(code) ? t(`errors.${code}`) : t("errors.generic");
  };

  if (peek.isPending) return <LoadingState rows={2} />;
  if (peek.isError) return <ErrorState message={reason(peek.error)} />;
  const data = peek.data;
  if ("error" in data) {
    return (
      <section className="ui-card notif-stack" aria-labelledby="ack-title">
        <h1 id="ack-title">{t("title")}</h1>
        <Banner tone="warning">{(LINK_ERRORS as readonly string[]).includes(data.error) ? t(`errors.${data.error}`) : t("errors.generic")}</Banner>
        <Link href="/">{t("home")}</Link>
      </section>
    );
  }
  const alertHref = `/?alert=${data.alertId}`;
  if (confirm.isSuccess) {
    return (
      <section className="ui-card notif-stack" aria-labelledby="ack-title">
        <h1 id="ack-title">{t("title")}</h1>
        <Banner tone="success">{confirm.data.acknowledged ? t("done") : t("alreadyHandled")}</Banner>
        <Link href={alertHref}>{t("openAlert")}</Link>
      </section>
    );
  }
  return (
    <form
      className="ui-card notif-stack"
      aria-labelledby="ack-title"
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate();
      }}
    >
      <h1 id="ack-title">{t("title")}</h1>
      {data.status !== "open" ? <Banner tone="info">{t("alreadyHandled")}</Banner> : <p>{t("question")}</p>}
      {confirm.isError ? <FormError>{reason(confirm.error)}</FormError> : null}
      {data.status === "open" ? <TextField label={t("note")} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /> : null}
      <div className="notif-actions">
        {data.status === "open" ? (
          <Button type="submit" variant="primary" disabled={confirm.isPending}>
            {t("confirm")}
          </Button>
        ) : null}
        <Link href={alertHref}>{t("openAlert")}</Link>
      </div>
    </form>
  );
}
