import type { ReactNode } from "react";
import { Shell } from "@/features/shell/components/Shell";
import { isDemoMode } from "@/features/shell/server/demo";
import { guard } from "@/features/shell/server/guard";

export const dynamic = "force-dynamic";

/** Every screen below this layout requires a live session; the check runs on the server for each request. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { session } = await guard();
  return (
    <Shell user={session.user} expiresAt={session.expiresAt.toISOString()} demo={isDemoMode()}>
      {children}
    </Shell>
  );
}
