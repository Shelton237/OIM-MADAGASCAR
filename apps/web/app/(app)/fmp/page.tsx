import { getTranslations } from "next-intl/server";
import { FmpPage } from "@/features/dashboards/pages/FmpPage";

export async function generateMetadata() {
  const t = await getTranslations("fmp");
  return { title: t("title") };
}

export default function Page() {
  return <FmpPage />;
}
