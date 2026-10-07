import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("shell.home");
  return { title: t("title") };
}

/** Landing screen. The dashboards feature replaces this page when it ships. */
export default async function HomePage() {
  const t = await getTranslations("shell.home");
  return (
    <section aria-labelledby="home-title">
      <h1 id="home-title">{t("title")}</h1>
      <p>{t("intro")}</p>
    </section>
  );
}
