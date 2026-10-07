import { redirect } from "next/navigation";
import { ADMIN_SECTIONS } from "@/features/admin/sections";
import { canAnyOf } from "@/features/shell/lib/access";
import { guard } from "@/features/shell/server/guard";

export const dynamic = "force-dynamic";

/** Sends the caller to the first section they may open. */
export default async function AdminIndex() {
  const { session } = await guard();
  const first = ADMIN_SECTIONS.find((s) => canAnyOf(session.user, s.anyOf));
  redirect(first ? first.href : "/");
}
