"use client";

import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { useToast } from "@/features/shell/ui/Toast";
import { updateProject, type ProjectRecord } from "./api";
import { invalidateProjects } from "./EditProjectDialog";

/** Archives an active project or restores an archived one, after confirmation. Nothing is deleted either way. */
export function ArchiveProjectDialog({ project, onClose }: { project: ProjectRecord; onClose: () => void }) {
  const t = useTranslations("proj.archive");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const restoring = project.status === "archived";
  const change = useMutation({
    mutationFn: () => updateProject(project.id, { status: restoring ? "active" : "archived" }),
    onSuccess: async (saved) => {
      await invalidateProjects(queryClient);
      notify(t(restoring ? "restored" : "archived", { name: saved.name }));
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={t(restoring ? "restoreTitle" : "title")}
      confirmLabel={t(restoring ? "restoreConfirm" : "confirm")}
      busy={change.isPending}
      error={change.isError ? t("failed") : null}
      onCancel={onClose}
      onConfirm={() => change.mutate()}
    >
      {t(restoring ? "restoreBody" : "body", { name: project.name })}
    </ConfirmDialog>
  );
}
