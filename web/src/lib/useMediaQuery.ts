import { useCallback, useSyncExternalStore } from 'react';

/**
 * The phone/desktop breakpoint. Kept in sync by hand with the single
 * `@media (max-width: 768px)` block at the foot of styles.css — the CSS owns
 * layout, this hook owns the cases CSS cannot express (which nav component to
 * mount, table vs. cards, and the zoom hit-radius math).
 */
export const MOBILE_QUERY = '(max-width: 768px)';

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query],
  );

  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}
