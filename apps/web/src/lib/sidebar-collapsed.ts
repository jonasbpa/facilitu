import { useState } from 'react';

const COLLAPSED_KEY = 'facilitu.sidebar.collapsed';

/** The rail choice is a per-device convenience; storage may be blocked, so default to open. */
export function useSidebarCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const update = (next: boolean) => {
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // Not remembered: the choice still applies to this visit.
    }
  };
  return [collapsed, update];
}
