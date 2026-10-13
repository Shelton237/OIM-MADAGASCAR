"use client";

import { createContext, useContext, type ReactNode } from "react";

const DemoModeContext = createContext(false);

/** Exposes the demonstration flag (DEMO_MODE, read on the server by the app layout) to client screens. */
export function DemoModeProvider({ demo, children }: { demo: boolean; children: ReactNode }) {
  return <DemoModeContext.Provider value={demo}>{children}</DemoModeContext.Provider>;
}

/** True on a demonstration instance: screens must not present synthetic data as live collection (no "synced 6 min ago"). */
export function useDemoMode(): boolean {
  return useContext(DemoModeContext);
}
