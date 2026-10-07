import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/features/shell/components/Forbidden";
import { guard } from "@/features/shell/server/guard";
import { ReportsPage } from "@/features/reports/ReportsPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("rep");
  return { title: t("title") };
}

export default async function Page() {
  const { forbidden } = await guard({ anyOf: ["report:draft", "data:read"] });
  if (forbidden) return <Forbidden />;
  return (
    <Suspense>
      <ReportsPage />
    </Suspense>
  );
}
