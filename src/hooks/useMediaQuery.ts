import { useEffect, useState } from 'react';

/**
 * Subscribe to a CSS media query from React.
 *
 * Three page-level layouts (Overtime, AuditTrail, EmployeeDirectory) used to
 * carry their own copy of this hook, and the app shell had an unguarded inline
 * one. They had drifted (different defaults, one missing the matchMedia guard),
 * which made the shell impossible to render under jsdom and let the same data
 * table reflow at different widths per page.
 *
 * @param query          CSS media query, e.g. '(min-width: 768px)'
 * @param defaultMatches Value used when matchMedia is unavailable (SSR, jsdom).
 *                       Pick the layout you want tests to exercise.
 */
export function useMediaQuery(query: string, defaultMatches = true): boolean {
  const read = (): boolean => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return defaultMatches;
    try {
      return window.matchMedia(query).matches;
    } catch {
      return defaultMatches;
    }
  };

  const [matches, setMatches] = useState(read);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    // Safari < 14 only has the deprecated addListener API.
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [query, defaultMatches]);

  return matches;
}

export default useMediaQuery;
