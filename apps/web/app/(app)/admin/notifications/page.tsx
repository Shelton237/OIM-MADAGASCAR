import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { NotificationsAdmin } from "@/features/notifications/NotificationsAdmin";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.notif");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="notifications">
      <Suspense>
        <NotificationsAdmin />
      </Suspense>
    </AdminGate>
  );
}
