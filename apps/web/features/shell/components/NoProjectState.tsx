"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCan } from "../auth/SessionProvider";
import { EmptyState } from "../ui/States";

/** Link that opens the "new project" dialog of the administration overview (getting-started checklist). */
export const CREATE_PROJECT_HREF = "/admin?create=project";

/**
 * Empty state of a screen that needs a project, worded for the reader: an administrator of an empty instance is
 * offered to create the first project; any other user learns why nothing shows and what will change it.
 */
export function NoProjectState() {
  const t = useTranslations("shell.empty");
  const canCreate = useCan("project:create");
  if (canCreate)
    return (
      <EmptyState
        action={
          <Link className="ui-btn" data-variant="primary" href={CREATE_PROJECT_HREF}>
            {t("createProject")}
          </Link>
        }
      >
        {t("noProjectAdmin")}
      </EmptyState>
    );
  return <EmptyState>{t("noProjectMember")}</EmptyState>;
}
