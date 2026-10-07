"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export interface BannerPresence {
  /** Share of non-validated data in the current view (0 to 1), when known. */
  share: number | null;
  /** The banner is mounted but scrolled out of the viewport. */
  offscreen: boolean;
}

interface Value {
  presence: BannerPresence | null;
  setPresence: (value: BannerPresence | null) => void;
}

const Ctx = createContext<Value>({ presence: null, setPresence: () => {} });

/** Lets the context bar show a compact chip while the provisional banner is out of view (00-design-system.md 7.3). */
export function DataStateProvider({ children }: { children: ReactNode }) {
  const [presence, setPresence] = useState<BannerPresence | null>(null);
  const value = useMemo(() => ({ presence, setPresence }), [presence]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDataState(): Value {
  return useContext(Ctx);
}
