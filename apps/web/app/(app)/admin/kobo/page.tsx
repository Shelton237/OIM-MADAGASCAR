import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { KoboPage } from "@/features/admin/kobo/KoboPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.kobo");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="kobo">
      <Suspense>
        <KoboPage />
      </Suspense>
    </AdminGate>
  );
}
