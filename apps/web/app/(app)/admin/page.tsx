import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { AdminOverview } from "@/features/admin/AdminOverview";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("adm");
  return { title: t("title") };
}

/** Overview of the console; the layout already restricts it to users holding at least one administration right. */
export default function AdminIndex() {
  return (
    <Suspense>
      <AdminOverview />
    </Suspense>
  );
}
