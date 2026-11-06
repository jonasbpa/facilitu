/** Shared look of every control: keyboard focus shows the brand ring (design system). */
export const focusRing = 'focus-visible:shadow-focus-ring focus-visible:outline-none';

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}
