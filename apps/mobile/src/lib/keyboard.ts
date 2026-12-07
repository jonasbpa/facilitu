import { useCallback, useEffect, useState } from 'react';
import { Keyboard, type LayoutChangeEvent, Platform } from 'react-native';

/**
 * Where a view starts in the window, for `KeyboardAvoidingView.keyboardVerticalOffset`.
 *
 * The keyboard reports its top in window coordinates, but the avoiding view only knows its frame
 * inside its parent, so the offset must be the parent's distance from the top of the window
 * (status bar plus header). Measuring it beats a fixed number: the header height differs between
 * Android and iOS, and Android draws edge to edge, so the status bar counts too.
 */
export function useWindowTop() {
  const [top, setTop] = useState(0);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const view = event.currentTarget;
    if (typeof view !== 'number') view.measureInWindow((_x, y) => setTop(y));
  }, []);
  return { top, onLayout };
}

/** Whether the software keyboard is up. Android only sends the "did" events. */
export function useKeyboardShown() {
  const [shown, setShown] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hide = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const subscriptions = [
      Keyboard.addListener(show, () => setShown(true)),
      Keyboard.addListener(hide, () => setShown(false)),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, []);
  return shown;
}
