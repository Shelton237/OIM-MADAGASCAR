"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/features/shell/lib/api";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { createProject, type ProjectRecord } from "../api";
import { adminErrorMessage } from "../errors";
import { UnclaimedIssues, useFieldErrors } from "../field-errors";

/** Same rule as createProjectInputSchema of @mdp/shared; the server checks again. */
const CODE_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const PROJECT_FIELDS = ["code", "name", "description"] as const;

/** Suggested code from the name: lower case, accents removed, other characters turned into dashes. */
export function suggestCode(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|-+$/g, "")
    .slice(0, 40);
}

/** First project of an empty instance, or any new one (project:create). The new project becomes the one in focus. */
export function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated?: (project: ProjectRecord) => void }) {
  const t = useTranslations("adm.start.project");
  const te = useTranslations("adm.errors");
  const tf = useTranslations("adm.fieldErrors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { setProjectId } = useProjectContext();
  const server = useFieldErrors();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [codeEdited, setCodeEdited] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [description, setDescription] = useState("");
  const [local, setLocal] = useState<{ name?: string; code?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => createProject({ code: code.trim(), name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) }),
    onSuccess: async (project) => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["context", "projects"] }), queryClient.invalidateQueries({ queryKey: ["admin"] })]);
      setProjectId(project.id);
      notify(t("created", { name: project.name }));
      onClose();
      // The caller leads the user to the next step (the project sheet, where the first round is created).
      onCreated?.(project);
    },
    onError: (error) => {
      const fields = server.capture(error);
      if (error instanceof ApiError && error.code === "conflict") {
        setLocal({ code: t("codeTaken") });
        setShowCode(true);
      }
      else if (Object.keys(fields).length > 0) setFormError(tf("fix"));
      else setFormError(adminErrorMessage(te, error));
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    server.clear();
    const next: typeof local = {};
    if (!name.trim()) next.name = t("nameRequired");
    if (code.trim().length < 2 || !CODE_PATTERN.test(code.trim())) next.code = t("codeInvalid");
    setLocal(next);
    if (next.code) setShowCode(true);
    if (Object.keys(next).length === 0) save.mutate();
  }

  return (
    <Dialog title={t("title")} onClose={onClose} hideClose>
      <form onSubmit={onSubmit} noValidate>
        {formError ? <FormError>{formError}</FormError> : null}
        <UnclaimedIssues issues={server.issues} claimed={PROJECT_FIELDS} />
        <TextField
          label={t("name")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!codeEdited) setCode(suggestCode(e.target.value));
          }}
          error={local.name ?? server.fieldError("name")}
          autoComplete="off"
          maxLength={200}
          data-autofocus
          required
        />
        {/* The identifier is derived from the name; it is only shown to change it, or when it has to be corrected. */}
        <details className="ui-details" open={showCode} onToggle={(e) => setShowCode(e.currentTarget.open)}>
          <summary>{t("codeSummary")}</summary>
          <TextField
            label={t("code")}
            help={t("codeHelp")}
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setCodeEdited(true);
            }}
            error={local.code ?? server.fieldError("code")}
            autoComplete="off"
            maxLength={40}
            required
          />
        </details>
        <TextField
          label={t("description")}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={server.fieldError("description")}
          autoComplete="off"
          maxLength={2000}
        />
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={save.isPending}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {t("submit")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
