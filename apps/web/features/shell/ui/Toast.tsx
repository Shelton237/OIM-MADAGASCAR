"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

interface ToastItem {
  id: number;
  message: string;
}

const ToastContext = createContext<{ notify: (message: string, kind?: "info" | "error") => void }>({ notify: () => {} });

/** Toasts are announced politely; errors stay at least 5 seconds (00-design-system.md 5.13). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  const notify = useCallback((message: string, kind: "info" | "error" = "info") => {
    const id = ++counter.current;
    setItems((current) => [...current, { id, message }]);
    window.setTimeout(() => setItems((current) => current.filter((i) => i.id !== id)), kind === "error" ? 8000 : 5000);
  }, []);

  const value = useMemo(() => ({ notify }), [notify]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="ui-toasts" role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className="ui-toast">
            {item.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
