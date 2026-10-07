import { getTranslations } from "next-intl/server";
import Link from "next/link";

/** Rendered by a layout when the session is valid but lacks the permission. The API refuses the same calls anyway. */
export async function Forbidden() {
  const t = await getTranslations("common");
  return (
    <div className="ui-card" role="alert">
      <h1>{t("accessDeniedTitle")}</h1>
      <p>{t("forbidden")}</p>
      <Link href="/">{t("backHome")}</Link>
    </div>
  );
}
