import { getTranslations } from "next-intl/server";
import { FmsPage } from "@/features/dashboards/pages/FmsPage";

export async function generateMetadata() {
  const t = await getTranslations("fms");
  return { title: t("title") };
}

export default function Page() {
  return <FmsPage />;
}
