import { webPushSubscriptionRequestSchema } from '@facilitu/contracts';
import { useEffect } from 'react';

import { apiClient } from '../api';

/** iOS only exposes these to a site opened from the Home Screen. */
export function webPushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** An iPhone or iPad in the browser: push exists once the site is on the Home Screen. */
export function needsInstallForPush(): boolean {
  const { userAgent, platform, maxTouchPoints } = navigator;
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  return ios && !webPushSupported();
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration ? registration.pushManager.getSubscription() : null;
}

function register(subscription: PushSubscription): Promise<void> {
  return apiClient.registerWebPush(webPushSubscriptionRequestSchema.parse(subscription.toJSON()));
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

/** Subscribes this browser, replacing a subscription made with an older server key. */
export async function enableWebPush(publicKey: string): Promise<void> {
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = base64UrlToBytes(publicKey);
  const existing = await pushManager.getSubscription();
  if (existing && !sameKey(existing, key)) await existing.unsubscribe();
  const subscription =
    existing && sameKey(existing, key)
      ? existing
      : await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await register(subscription);
}

export async function disableWebPush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await apiClient.removeWebPush(subscription.endpoint);
  await subscription.unsubscribe();
}

export async function webPushEnabled(): Promise<boolean> {
  return (await currentSubscription()) !== null;
}

/**
 * While signed in, this browser's subscription follows the session: signing out stops the messages,
 * so each new session has to claim it. Never asks for permission, which needs a tap in Settings.
 */
export function useWebPushSession(wanted: boolean): void {
  useEffect(() => {
    if (!wanted || !webPushSupported() || Notification.permission !== 'granted') return;
    void currentSubscription()
      .then((subscription) => (subscription ? register(subscription) : undefined))
      .catch(() => undefined);
  }, [wanted]);
}
