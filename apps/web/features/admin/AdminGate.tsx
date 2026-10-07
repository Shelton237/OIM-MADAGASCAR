import type { ReactNode } from "react";
import { Forbidden } from "@/features/shell/components/Forbidden";
import { guard } from "@/features/shell/server/guard";
import { sectionByKey, type SectionKey } from "./sections";

/**
 * Server-side gate of one console section. It improves navigation only: every API route behind the section
 * verifies the session and the exact right again (R-NF-11).
 */
export async function AdminGate({ section, children }: { section: SectionKey; children: ReactNode }) {
  const { forbidden } = await guard({ anyOf: sectionByKey(section).anyOf });
  if (forbidden) return <Forbidden />;
  return <>{children}</>;
}
