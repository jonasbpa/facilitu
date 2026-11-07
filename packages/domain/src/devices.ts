/** What a User-Agent header says about the device behind a session or passkey. */
export interface DeviceInfo {
  /** `app` for the Facilitu mobile app, `browser` for a recognised browser. */
  client: 'app' | 'browser' | null;
  /** Browser brand ("Edge", "Chrome", …); null for the app or an unknown browser. */
  browser: string | null;
  /** Operating system ("Windows", "Android", …). */
  system: string | null;
  mobile: boolean;
}

// Order matters: Chromium forks (Edge, Opera, Samsung) also send "Chrome/" and "Safari/", and
// Chrome sends "Safari/" too, so the more specific tokens come first.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];

// Android before Linux (Android UAs contain "Linux"); iOS before macOS (iOS UAs say "like Mac OS X").
const SYSTEMS: [RegExp, string][] = [
  [/Windows/, 'Windows'],
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Macintosh|Mac OS/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

/**
 * The app sends `Facilitu/<version> (Android …)`; Android builds before it named itself sent
 * OkHttp's default `okhttp/<version>`.
 */
const APP = /^(?:Facilitu|okhttp)\//i;

function match(table: [RegExp, string][], userAgent: string): string | null {
  return table.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
}

export function describeUserAgent(userAgent: string | null | undefined): DeviceInfo {
  const ua = userAgent ?? '';
  if (APP.test(ua)) {
    // Old OkHttp builds were Android-only and carry no system.
    return { client: 'app', browser: null, system: match(SYSTEMS, ua) ?? 'Android', mobile: true };
  }
  const browser = match(BROWSERS, ua);
  return {
    client: browser ? 'browser' : null,
    browser,
    system: match(SYSTEMS, ua),
    mobile: /android|iphone|ipad|ipod|mobile/i.test(ua),
  };
}
