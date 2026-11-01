import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LoginFrame } from "@/features/shell/auth/LoginFrame";
import { MfaChallengeForm } from "@/features/shell/auth/MfaChallengeForm";
import { safeNextPath } from "@/features/shell/lib/preferences";
import { getServerSession } from "@/features/shell/server/session";
import "@/features/shell/auth/mfa.css";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("auth.mfa");
  return { title: t("title") };
}

/** Second step of the sign-in: only reachable with a pending session (password accepted, code awaited). */
export default async function MfaChallengePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const next = Array.isArray(params.next) ? params.next[0] : params.next;
  const { session, hadCookie } = await getServerSession();
  if (!session) redirect(hadCookie ? "/login?reason=expired" : "/login");
  if (session.mfaVerified) redirect(safeNextPath(next));
  return (
    <LoginFrame>
      <MfaChallengeForm next={next} />
    </LoginFrame>
  );
}
