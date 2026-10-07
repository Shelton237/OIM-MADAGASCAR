import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { ExportPage } from "@/features/admin/export/ExportPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.export");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="export">
      <Suspense>
        <ExportPage />
      </Suspense>
    </AdminGate>
  );
}
