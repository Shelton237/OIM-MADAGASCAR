"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/features/shell/ui/Button";

/** Copies a value to the clipboard and says so in a polite live region. The value itself is never logged or stored. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useTranslations("adm.kobo.copy");
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <span className="kobo-copy">
      <Button size="sm" onClick={copy} aria-label={label}>
        {t("action")}
      </Button>
      <span role="status" className="tiny">
        {state === "copied" ? t("done") : state === "failed" ? t("failed") : ""}
      </span>
    </span>
  );
}
