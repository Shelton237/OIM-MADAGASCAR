import { getTranslations } from "next-intl/server";
import { HomeDashboards } from "./HomeDashboards";

export async function generateMetadata() {
  const t = await getTranslations("dash");
  return { title: t("title") };
}

/**
 * Landing screen: dashboards composed from the widget library, with the map widget wired in HomeDashboards.
 */
export default function HomePage() {
  return <HomeDashboards />;
}
