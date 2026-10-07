import { getTranslations } from "next-intl/server";
import { ChangePasswordForm } from "@/features/shell/auth/ChangePasswordForm";
import { LocaleSwitcher, ThemeToggle } from "@/features/shell/components/PreferenceControls";
import { safeNextPath } from "@/features/shell/lib/preferences";
import { guard } from "@/features/shell/server/guard";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("auth.changePassword");
  return { title: t("title") };
}

export default async function ChangePasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Reachable while a password change is pending; anonymous callers are sent to the login page.
  const { session } = await guard({ allowPasswordChangePending: true });
  const params = await searchParams;
  const next = Array.isArray(params.next) ? params.next[0] : params.next;
  return (
    <div className="auth-page">
      <div className="ui-card auth-card">
        <div className="auth-tools">
          <ThemeToggle />
          <LocaleSwitcher />
        </div>
        <ChangePasswordForm forced={session.user.mustChangePassword} next={safeNextPath(next)} />
      </div>
    </div>
  );
}
