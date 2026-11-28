"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

interface FilterSlotValue {
  node: HTMLElement | null;
  setNode: (node: HTMLElement | null) => void;
}

const Ctx = createContext<FilterSlotValue | null>(null);

/** Holds the place, inside the screen in view, where the project and round selectors are shown. */
export function FilterSlotProvider({ children }: { children: ReactNode }) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  return <Ctx.Provider value={{ node, setNode }}>{children}</Ctx.Provider>;
}

export function useFilterSlot(): HTMLElement | null {
  return useContext(Ctx)?.node ?? null;
}

/**
 * Place of the project and round selectors under the title of a screen (reference mock-ups 02 and 03). The shell
 * fills it; outside the shell (unit tests of a screen) it stays empty.
 */
export function ScreenFilters() {
  const slot = useContext(Ctx);
  return <div className="screen-filters" ref={slot?.setNode} />;
}
