import { getTranslations } from "next-intl/server";
import { MapPage } from "@/features/map/MapPage";

export async function generateMetadata() {
  const t = await getTranslations("shell.nav.side");
  return { title: t("map") };
}

export default function Page() {
  return <MapPage />;
}
