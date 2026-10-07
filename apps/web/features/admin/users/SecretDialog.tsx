"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { Banner } from "@/features/shell/ui/Tags";

/**
 * Shows a generated password once. It lives only in this component's props: the parent drops it as soon as
 * the dialog is closed, and it is never written to storage or to the query cache.
 */
export function SecretDialog({ title, email, password, onClose }: { title: string; email: string; password: string; onClose: () => void }) {
  const t = useTranslations("adm.users.secret");
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose} hideClose persistent>
      <Banner tone="warning">{t("warning")}</Banner>
      <p className="small">{t("account", { email })}</p>
      <code className="ui-secret" data-testid="generated-password">
        {password}
      </code>
      <p className="small" role="status">
        {copied ? t("copied") : t("mustChange")}
      </p>
      <div className="ui-dialog-actions">
        <Button onClick={copy}>{t("copy")}</Button>
        <Button variant="primary" data-autofocus onClick={onClose}>
          {t("done")}
        </Button>
      </div>
    </Dialog>
  );
}
