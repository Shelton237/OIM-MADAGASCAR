import { getTranslations } from "next-intl/server";
import { ProjectSheet } from "@/features/projects/ProjectSheet";

export async function generateMetadata() {
  const t = await getTranslations("proj");
  return { title: t("title") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProjectSheet projectId={id} />;
}
