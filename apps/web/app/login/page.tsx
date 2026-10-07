import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/features/shell/auth/LoginForm";
import { LocaleSwitcher, ThemeToggle } from "@/features/shell/components/PreferenceControls";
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

  const t = await getTranslations("shell");
  return (
    <div className="auth-page">
      <div className="ui-card auth-card">
        <div className="auth-tools">
          <ThemeToggle />
          <LocaleSwitcher />
        </div>
        {/* Blue logo on light surfaces, white logo on dark ones (00-design-system.md section 6). */}
        <img className="auth-logo auth-logo-light" src="/brand/iom-logo-75-blue.svg" alt={t("brand.altPlain")} height={40} />
        <img className="auth-logo auth-logo-dark" src="/brand/iom-logo-75-white.svg" alt={t("brand.altPlain")} height={40} />
        <LoginForm next={next} reason={reason} />
      </div>
    </div>
  );
}
