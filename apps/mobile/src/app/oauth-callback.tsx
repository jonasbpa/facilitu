import { Redirect } from 'expo-router';

/**
 * facilitu://oauth-callback is caught by the browser session that started the sign-in; if
 * Android opens the app with it instead, there is nothing to show here.
 */
export default function OAuthCallback() {
  return <Redirect href="/" />;
}
