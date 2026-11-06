import { createContext, use } from 'react';

export interface HideValues {
  hidden: boolean;
  toggle: () => void;
}

export const HideValuesContext = createContext<HideValues>({
  hidden: false,
  toggle: () => undefined,
});

/** "Ocultar valores" state of this device. */
export function useHideValues(): HideValues {
  return use(HideValuesContext);
}
