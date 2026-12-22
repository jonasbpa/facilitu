import { webPushSubscriptionRequestSchema } from '@facilitu/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { apiClient } from '../api';

const OPTED_IN = 'facilitu.web-push';
export const WEB_PUSH_STATE_KEY = ['web-push-state'];

let turn: Promise<unknown> = Promise.resolve();
/** One change at a time: a background refresh must not undo a tap that turns the alerts off. */
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const result = turn.then(change);
  turn = result.catch(() => undefined);
  return result;
}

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
export function enableWebPush(publicKey: string): Promise<void> {
  return inTurn(() => subscribe(publicKey));
}

async function subscribe(publicKey: string): Promise<void> {
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = base64UrlToBytes(publicKey);
  const existing = await pushManager.getSubscription();
  const usable =
    existing &&
    sameKey(existing, key) &&
    (existing.expirationTime === null || existing.expirationTime > Date.now());
  if (existing && !usable) {
    // Saved first, so an interruption from here on is finished the next time the app opens.
    localStorage.setItem(OPTED_IN, '1');
    await existing.unsubscribe();
  }
  const subscription =
    existing && usable
      ? existing
      : await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await register(subscription);
  localStorage.setItem(OPTED_IN, '1');
  // Optional: the push service refuses the old address, and the worker then deletes it.
  if (existing && !usable) await apiClient.removeWebPush(existing.endpoint).catch(() => undefined);
}

export function disableWebPush(): Promise<void> {
  return inTurn(unsubscribe);
}

async function unsubscribe(): Promise<void> {
  localStorage.removeItem(OPTED_IN);
  const subscription = await currentSubscription();
  if (!subscription) return;
  await apiClient.removeWebPush(subscription.endpoint);
  await subscription.unsubscribe();
}

export async function webPushEnabled(publicKey: string): Promise<boolean> {
  const subscription = await currentSubscription();
  if (
    Notification.permission !== 'granted' ||
    !subscription ||
    !sameKey(subscription, base64UrlToBytes(publicKey)) ||
    (subscription.expirationTime !== null && subscription.expirationTime <= Date.now())
  )
    return false;
  return (await apiClient.webPushStatus(subscription.endpoint)).active;
}

export async function testWebPush(): Promise<boolean> {
  const subscription = await currentSubscription();
  return subscription !== null && (await apiClient.testWebPush(subscription.endpoint)).accepted;
}

/** Registers this browser again when the person turned alerts on here. Returns whether it did. */
export function refreshWebPush(): Promise<boolean> {
  return inTurn(async () => {
    if (!(await currentSubscription()) && localStorage.getItem(OPTED_IN) !== '1') return false;
    const publicKey = await apiClient.getWebPushKey();
    if (!publicKey) return false;
    await subscribe(publicKey);
    return true;
  });
}

/**
 * While signed in, this browser's subscription follows the session: signing out stops the messages,
 * so each new session has to claim it. Never asks for permission, which needs a tap in Settings.
 */
export function useWebPushSession(wanted: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!wanted || !webPushSupported()) return;
    const refreshWhenActive = () => {
      if (Notification.permission !== 'granted' || document.visibilityState === 'hidden') return;
      void refreshWebPush()
        .then((renewed) =>
          renewed ? queryClient.invalidateQueries({ queryKey: WEB_PUSH_STATE_KEY }) : undefined,
        )
        .catch(() => undefined);
    };
    refreshWhenActive();
    const refreshWhenReplaced = (event: MessageEvent<{ type?: string } | null>) => {
      if (event.data?.type === 'push-subscription-change') refreshWhenActive();
    };
    document.addEventListener('visibilitychange', refreshWhenActive);
    navigator.serviceWorker.addEventListener('message', refreshWhenReplaced);
    return () => {
      document.removeEventListener('visibilitychange', refreshWhenActive);
      navigator.serviceWorker.removeEventListener('message', refreshWhenReplaced);
    };
  }, [wanted, queryClient]);
}
