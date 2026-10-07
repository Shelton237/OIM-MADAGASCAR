import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { SettingsPage } from "@/features/admin/settings/SettingsPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.settings");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="settings">
      <Suspense>
        <SettingsPage />
      </Suspense>
    </AdminGate>
  );
}
