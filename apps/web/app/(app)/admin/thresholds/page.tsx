import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { ThresholdsPage } from "@/features/admin/thresholds/ThresholdsPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.thr");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="thresholds">
      <Suspense>
        <ThresholdsPage />
      </Suspense>
    </AdminGate>
  );
}
