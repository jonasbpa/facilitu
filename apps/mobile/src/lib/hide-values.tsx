import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { HideValuesContext } from './hide-values-context';
import { readItem, writeItem } from './storage';

const STORAGE_KEY = 'facilitu.hide-values';

/** "Ocultar valores", remembered per device (docs/design-system.md, Privacy). */
export function HideValuesProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    void readItem(STORAGE_KEY)
      .then((stored) => setHidden(stored === '1'))
      .catch(() => undefined);
  }, []);

  const toggle = useCallback(() => {
    setHidden((value) => {
      void writeItem(STORAGE_KEY, value ? '0' : '1').catch(() => undefined);
      return !value;
    });
  }, []);

  const value = useMemo(() => ({ hidden, toggle }), [hidden, toggle]);
  return <HideValuesContext value={value}>{children}</HideValuesContext>;
}
