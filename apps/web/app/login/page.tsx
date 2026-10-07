import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/features/shell/auth/LoginForm";
import { LoginFrame } from "@/features/shell/auth/LoginFrame";
import { safeNextPath } from "@/features/shell/lib/preferences";
import { getServerSession } from "@/features/shell/server/session";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("auth.login");
  return { title: t("title") };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const next = one(params.next);
  const reason = one(params.reason);

  // Already signed in: go straight to the destination (a pending password change is handled by the layouts).
  const { session } = await getServerSession();
  if (session && !reason) redirect(safeNextPath(next));

  return (
    <LoginFrame>
      <LoginForm next={next} reason={reason} />
    </LoginFrame>
  );
}
