"use client";

import { useTranslations } from "next-intl";
import { Banner } from "@/features/shell/ui/Tags";
import { BoundariesImport } from "./BoundariesImport";
import { UnitsImport } from "./UnitsImport";

/** Import tab of Administration > Geography: units first (parents before children), then their boundaries. */
export function ReferenceImport() {
  const t = useTranslations("adm.geoImport");
  return (
    <div className="geo-stack">
      <Banner tone="info">{t("order")}</Banner>
      <UnitsImport />
      <BoundariesImport />
    </div>
  );
}
