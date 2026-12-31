import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event { prompt: () => Promise<void> }
interface Pwa { install: InstallEvent | null; installed: boolean; update: ServiceWorker | null }

let state: Pwa = { install: null, installed: false, update: null };
const listeners = new Set<() => void>();
const set = (change: Partial<Pwa>) => { state = { ...state, ...change }; listeners.forEach((notify) => notify()); };

/** Called once when the app starts. Development builds have no service worker, so changes always show at once. */
export function startPwa() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  set({ installed: standalone });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); set({ install: e as InstallEvent }); });
  window.addEventListener('appinstalled', () => set({ install: null, installed: true }));
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
    const check = () => { if (registration.waiting && navigator.serviceWorker.controller) set({ update: registration.waiting }); };
    check();
    registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', check));
    setInterval(() => void registration.update().catch(() => {}), 3_600_000);
  }).catch(() => {}); // the app still works online without it
}
export const usePwa = () => useSyncExternalStore((notify) => { listeners.add(notify); return () => { listeners.delete(notify); }; }, () => state);

export function applyUpdate() {
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  state.update?.postMessage('update');
}
export async function install() {
  await state.install?.prompt();
  set({ install: null }); // the browser allows each prompt once
}
export const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Asks the browser not to clear this app's storage when space runs low. It may say no. */
export const keepStorage = () => void navigator.storage?.persist?.().catch(() => false);
