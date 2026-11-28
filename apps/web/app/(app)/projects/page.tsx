import { getTranslations } from "next-intl/server";
import { ProjectsPage } from "@/features/projects/ProjectsPage";

export async function generateMetadata() {
  const t = await getTranslations("proj");
  return { title: t("title") };
}

/** Every signed-in user sees the projects they can read; the API filters the list and checks each change (R-NF-11). */
export default function Page() {
  return <ProjectsPage />;
}
