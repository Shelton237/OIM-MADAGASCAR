import { getTranslations } from "next-intl/server";
import { AckConfirm } from "@/features/notifications/AckConfirm";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("shell.notif.ack");
  return { title: t("title") };
}

/** Acknowledgement link of an alert message (ADR-0021). The (app) layout requires a session: login first, then back here. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <AckConfirm token={token} />;
}
