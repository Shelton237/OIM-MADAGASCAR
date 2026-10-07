import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { GeoPage } from "@/features/admin/geo/GeoPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.geo");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="geo">
      <Suspense>
        <GeoPage />
      </Suspense>
    </AdminGate>
  );
}
