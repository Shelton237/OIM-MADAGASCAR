import { getTranslations } from "next-intl/server";
import { MyNotifications } from "@/features/notifications/MyNotifications";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("shell.notif");
  return { title: t("title") };
}

/** Own notification settings: phone numbers (consent, verification) and channel preferences per event. */
export default function Page() {
  return <MyNotifications />;
}
