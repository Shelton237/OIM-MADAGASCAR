import type { ReactNode } from "react";
// Figtree (SIL OFL 1.1), self-hosted through the npm package: no request to a font CDN at runtime (R-CT-5).
import "@fontsource-variable/figtree/wght.css";
import "@/features/shell/styles/login.css";

export default function LoginLayout({ children }: { children: ReactNode }) {
  return children;
}
