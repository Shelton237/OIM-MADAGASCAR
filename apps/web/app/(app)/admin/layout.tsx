import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { AdminNav } from "@/features/admin/AdminNav";
import { Forbidden } from "@/features/shell/components/Forbidden";
import { ADMIN_ENTRY_ACTIONS } from "@/features/shell/nav";
import { guard } from "@/features/shell/server/guard";

export const dynamic = "force-dynamic";

/** Administration is restricted on the server (R-NF-11); the navigation entry is only a convenience. */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const { forbidden } = await guard({ anyOf: ADMIN_ENTRY_ACTIONS });
  if (forbidden) return <Forbidden />;
  const t = await getTranslations("adm");
  return (
    <>
      <div className="adm-head">
        <p className="adm-title">{t("title")}</p>
        <p className="adm-sub">{t("subtitle")}</p>
      </div>
      <p className="adm-mode" role="note">
        {t.rich("banner", { strong: (chunks) => <strong>{chunks}</strong> })}
      </p>
      <div className="adm-layout">
        <AdminNav />
        <div>{children}</div>
      </div>
    </>
  );
}
