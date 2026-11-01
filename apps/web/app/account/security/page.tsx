import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { MfaSettings } from "@/features/shell/auth/MfaSettings";
import { SessionProvider } from "@/features/shell/auth/SessionProvider";
import { LocaleSwitcher, ThemeToggle } from "@/features/shell/components/PreferenceControls";
import { guard } from "@/features/shell/server/guard";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("auth.security");
  return { title: t("title") };
}

/**
 * "My account > Security": second-factor enrolment, recovery codes, trusted devices (ADR-0028). Lives outside the
 * application shell, like the password-change page, because it must stay reachable when the role makes the factor
 * mandatory and the grace period is over (every other screen then redirects here).
 */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { session } = await guard({ allowMfaEnrolmentPending: true });
  const params = await searchParams;
  const required = params.required === "1";
  const t = await getTranslations("auth.security");
  return (
    <SessionProvider user={session.user} expiresAt={session.expiresAt.toISOString()}>
      <div className="auth-page mfa-page">
        <div className="auth-card mfa-card">
          <div className="auth-tools">
            <ThemeToggle />
            <LocaleSwitcher />
          </div>
          <h1>{t("title")}</h1>
          <p className="small">{t("intro")}</p>
          <MfaSettings required={required} />
          <p>
            <Link href="/">{t("back")}</Link>
          </p>
        </div>
      </div>
    </SessionProvider>
  );
}
