import { Redirect } from 'expo-router';

/** Signed-out entry point. */
export default function AuthIndex() {
  return <Redirect href="/login" />;
}
