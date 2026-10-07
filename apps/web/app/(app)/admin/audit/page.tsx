import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { AuditPage } from "@/features/admin/audit/AuditPage";

export async function generateMetadata() {
  const t = await getTranslations("adm.audit");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="audit">
      <AuditPage />
    </AdminGate>
  );
}
