"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { updateProject, type ProjectRecord } from "./api";

/** Name and description only: the code is the stable identifier of the project and is not editable. */
export function EditProjectDialog({ project, onClose }: { project: ProjectRecord; onClose: () => void }) {
  const t = useTranslations("proj.edit");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => updateProject(project.id, { name: name.trim(), description: description.trim() ? description.trim() : null }),
    onSuccess: async (saved) => {
      await invalidateProjects(queryClient);
      notify(t("saved", { name: saved.name }));
      onClose();
    },
    onError: () => setFormError(t("failed")),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setNameError(t("nameRequired"));
      return;
    }
    setNameError(undefined);
    save.mutate();
  }

  return (
    <Dialog title={t("title")} onClose={onClose} hideClose>
      <form onSubmit={onSubmit} noValidate>
        {formError ? <FormError>{formError}</FormError> : null}
        <TextField label={t("name")} value={name} onChange={(e) => setName(e.target.value)} error={nameError} maxLength={200} autoComplete="off" data-autofocus required />
        <div className="ui-field">
          <label className="ui-label" htmlFor="proj-edit-description">
            {t("description")}
          </label>
          <textarea id="proj-edit-description" className="ui-input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={4} />
        </div>
        <p className="small">{t("codeFixed", { code: project.code })}</p>
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={save.isPending}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {t("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Lists that show projects: this feature, the header selector and the administration overview. */
export function invalidateProjects(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    queryClient.invalidateQueries({ queryKey: ["context", "projects"] }),
    queryClient.invalidateQueries({ queryKey: ["admin"] }),
  ]);
}
