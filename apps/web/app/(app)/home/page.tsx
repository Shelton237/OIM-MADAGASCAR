import { getTranslations } from "next-intl/server";
import { HomePage } from "@/features/home/HomePage";

export async function generateMetadata() {
  const t = await getTranslations("shell.nav.side");
  return { title: t("home") };
}

/** Home of every signed-in user; each block asks the API only for what the user may read (R-NF-11). */
export default function Page() {
  return <HomePage />;
}
