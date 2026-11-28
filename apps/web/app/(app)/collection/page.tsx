import { getTranslations } from "next-intl/server";
import { DataPage } from "@/features/collection/DataPage";

export async function generateMetadata() {
  const t = await getTranslations("data");
  return { title: t("title") };
}

/** Each block of the page asks the API only for what the user may read (R-NF-11). */
export default function Page() {
  return <DataPage />;
}
