import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminGate } from "@/features/admin/AdminGate";
import { FeedPage } from "@/features/admin/feed/FeedPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm.feed");
  return { title: t("title") };
}

export default function Page() {
  return (
    <AdminGate section="feed">
      <Suspense>
        <FeedPage />
      </Suspense>
    </AdminGate>
  );
}
