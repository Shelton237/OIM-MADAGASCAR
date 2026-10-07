"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * One query-string parameter kept in sync with the address bar, so a view is a shareable link and the back
 * button stays coherent (02 section 5). It uses the History API directly: no dependency on the Next router.
 * `ready` is false until the first client read, so callers can hold their queries until the value is known.
 */
export function useUrlParam(key: string): { value: string | null; ready: boolean; set: (next: string | null) => void } {
  const [value, setValue] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const read = () => setValue(new URLSearchParams(window.location.search).get(key));
    read();
    setReady(true);
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [key]);

  const set = useCallback(
    (next: string | null) => {
      const url = new URL(window.location.href);
      if (next === null || next === "") url.searchParams.delete(key);
      else url.searchParams.set(key, next);
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      setValue(next === "" ? null : next);
    },
    [key],
  );

  return { value, ready, set };
}
