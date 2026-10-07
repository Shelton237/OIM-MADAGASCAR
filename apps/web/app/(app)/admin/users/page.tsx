import { getTranslations } from "next-intl/server";
import { UsersPage } from "@/features/admin/users/UsersPage";

export async function generateMetadata() {
  const t = await getTranslations("adm.users");
  return { title: t("title") };
}

export default function Page() {
  return <UsersPage />;
}
