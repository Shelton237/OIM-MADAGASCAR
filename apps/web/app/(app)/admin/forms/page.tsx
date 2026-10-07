import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { FormsPage } from "@/features/admin/kobo/FormsPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.forms");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="forms">
      <Suspense>
        <FormsPage />
      </Suspense>
    </AdminGate>
  );
}
