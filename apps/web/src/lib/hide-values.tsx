import { type ReactNode, useCallback, useMemo, useState } from 'react';

import { HideValuesContext } from './hide-values-context';

const STORAGE_KEY = 'facilitoo:hide-values';

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** "Ocultar valores", remembered per device (docs/design-system.md, Privacy). */
export function HideValuesProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(readStored);
  const toggle = useCallback(() => {
    setHidden((current) => {
      const next = !current;
      try {
        localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Private mode: the choice lasts for this tab only.
      }
      return next;
    });
  }, []);
  const value = useMemo(() => ({ hidden, toggle }), [hidden, toggle]);
  return <HideValuesContext value={value}>{children}</HideValuesContext>;
}
