import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BusIcon, PlaneIcon, ShipIcon } from "./LoginIcons";
import { isDemoMode } from "../server/demo";
import { LoginLanguage } from "./LoginLanguage";

/**
 * Dotted flight paths and waypoints drawn over the hero photo. The geometry is expressed in the 868 x 918 box of the
 * reference layout; the SVG is anchored like the photo so both stay aligned whatever the panel size.
 */
function HeroNetwork() {
  const dotted = { fill: "none", stroke: "#fff", strokeWidth: 1.4, strokeLinecap: "round", strokeDasharray: "0.1 5.2", opacity: 0.9 } as const;
  return (
    <svg className="lg-hero-net" viewBox="0 0 868 918" preserveAspectRatio="xMaxYMin slice" aria-hidden="true" focusable="false">
      <g {...dotted}>
        <path d="M311 287C390 252 470 232 540 236C630 242 700 300 748 357C795 415 824 465 834 506C845 535 857 575 868 615" />
        <path d="M540 236C585 200 655 180 748 189C790 195 830 225 868 250" />
        <path d="M758 182C800 165 840 150 868 142" opacity="0.7" />
        <path d="M748 357C710 364 670 378 630 390" />
        <path d="M834 506C800 535 789 570 787 597C784 640 782 670 781 695" />
        <path d="M787 597C820 625 850 670 868 722" />
      </g>
      <path d="M748 357C800 360 840 372 868 392" fill="none" stroke="#f5a623" strokeWidth="1.8" strokeLinecap="round" strokeDasharray="0.1 5.2" />
      <g stroke="#fff" strokeWidth="2">
        <circle cx="748" cy="189" r="7" fill="#fff" />
        <circle cx="748" cy="357" r="7" fill="#f5a623" />
        <circle cx="834" cy="506" r="7" fill="#cfe6ff" />
        <circle cx="311" cy="287" r="5" fill="#8cc4ff" strokeWidth="1.5" />
        <circle cx="787" cy="597" r="3.2" fill="#fff" strokeWidth="0.8" />
      </g>
    </svg>
  );
}

/** Two-column frame of the sign-in page and of its information pages: brand hero on the left, content on the right. */
export async function LoginFrame({ children }: { children: ReactNode }) {
  const t = await getTranslations("auth");
  const year = new Date().getFullYear();
  const demo = isDemoMode();
  return (
    <div className="lg-page">
      <aside className="lg-hero">
        <div className="lg-hero-photo" aria-hidden="true" />
        <HeroNetwork />
        <div className="lg-hero-inner">
          <div className="lg-brands">
            <img className="lg-brand-mdp" src="/brand/mdp-logo-white.svg" alt={t("hero.mdpAlt")} width={197} height={98} />
            <span className="lg-brand-sep" aria-hidden="true" />
            <span className="lg-brand-iom">
              <img src="/brand/iom-logo-75-white.svg" alt={t("hero.iomAlt")} width={204} height={50} />
            </span>
          </div>
          <div className="lg-spacer" />
          <div className="lg-hero-copy">
            <p className="lg-hero-title">
              <span>{t("hero.line1")}</span>
              <span>{t("hero.line2")}</span>
              <span className="lg-hero-accent">{t("hero.accent")}</span>
            </p>
            <span className="lg-hero-rule" aria-hidden="true" />
            <p className="lg-hero-body">{t("hero.body")}</p>
          </div>
          <div className="lg-spacer" />
          <ul className="lg-points" aria-label={t("hero.pointsLabel")}>
            <li>
              <PlaneIcon />
              <span>{t("hero.airports")}</span>
            </li>
            <li>
              <ShipIcon />
              <span>{t("hero.ports")}</span>
            </li>
            <li>
              <BusIcon />
              <span>{t("hero.stations")}</span>
            </li>
          </ul>
        </div>
      </aside>

      <main className="lg-main" id="main">
        <div className="lg-topbar">
          {demo ? <span className="lg-demo-badge">{t("demoBadge")}</span> : null}
          <LoginLanguage />
        </div>
        <div className="lg-center">
          <div className="lg-card">
            <img className="lg-card-logo" src="/brand/mdp-logo-blue.svg" alt={t("hero.mdpAlt")} width={184} height={92} />
            {children}
          </div>
        </div>
        <footer className="lg-footer">
          <span>{t("footer.copyright", { year })}</span>
          <nav aria-label={t("footer.label")}>
            <Link href="/login/info/privacy">{t("footer.privacy")}</Link>
            <Link href="/login/info/terms">{t("footer.terms")}</Link>
            <Link href="/login/info/help">{t("footer.help")}</Link>
          </nav>
        </footer>
      </main>
    </div>
  );
}
