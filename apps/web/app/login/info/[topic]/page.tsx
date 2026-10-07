import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LoginFrame } from "@/features/shell/auth/LoginFrame";

/** Information pages reachable from the sign-in page. Public (see PUBLIC_PATHS in the proxy), no data, no form. */
const TOPICS = {
  "forgot-password": { key: "forgotPassword", hasBody: true },
  "request-access": { key: "requestAccess", hasBody: true },
  privacy: { key: "privacy", hasBody: false },
  terms: { key: "terms", hasBody: false },
  help: { key: "help", hasBody: false },
} as const;

type Topic = keyof typeof TOPICS;

function isTopic(value: string): value is Topic {
  return Object.prototype.hasOwnProperty.call(TOPICS, value);
}

export function generateStaticParams() {
  return Object.keys(TOPICS).map((topic) => ({ topic }));
}

export async function generateMetadata({ params }: { params: Promise<{ topic: string }> }) {
  const { topic } = await params;
  if (!isTopic(topic)) return {};
  const t = await getTranslations("auth.info");
  return { title: t(`${TOPICS[topic].key}.title`) };
}

export default async function LoginInfoPage({ params }: { params: Promise<{ topic: string }> }) {
  const { topic } = await params;
  if (!isTopic(topic)) notFound();
  const { key, hasBody } = TOPICS[topic];
  const t = await getTranslations("auth.info");
  return (
    <LoginFrame>
      <div className="lg-form lg-info">
        <h1 className="lg-title">{t(`${key}.title`)}</h1>
        <p className="lg-sub">{hasBody ? t(`${key}.body`) : t("pending")}</p>
        <p className="lg-info-back">
          <Link href="/login">{t("back")}</Link>
        </p>
      </div>
    </LoginFrame>
  );
}
