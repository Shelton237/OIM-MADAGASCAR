import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/features/shell/components/Forbidden";
import { guard } from "@/features/shell/server/guard";
import { ValidationPage } from "@/features/workflow/ValidationPage";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("val");
  return { title: t("title") };
}

export default async function Page() {
  // The page is only a convenience for navigation; every API call re-checks the rights (R-NF-11).
  const { forbidden } = await guard({ anyOf: ["data:read"] });
  if (forbidden) return <Forbidden />;
  return (
    <Suspense>
      <ValidationPage />
    </Suspense>
  );
}
