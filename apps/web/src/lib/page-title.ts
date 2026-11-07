import { createContext, useContext, useLayoutEffect } from 'react';

/** Lets each page's heading reach the phone top bar, which sits outside the page. */
export const PageTitleContext = createContext<((title: string | null) => void) | null>(null);

/** Shows `title` in the phone top bar while the calling page is on screen. */
export function usePageTitle(title: string) {
  const setTitle = useContext(PageTitleContext);
  useLayoutEffect(() => {
    if (!setTitle) return;
    setTitle(title);
    return () => setTitle(null);
  }, [setTitle, title]);
}
