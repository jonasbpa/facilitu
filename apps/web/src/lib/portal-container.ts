import { createContext, useContext } from 'react';

/** Where menus and pickers portal to: the open <dialog> when inside one, else <body>. */
export const PortalContainer = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainer) ?? undefined;
}
