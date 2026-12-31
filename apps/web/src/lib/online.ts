import { useSyncExternalStore } from 'react';

const subscribe = (notify: () => void) => {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => { window.removeEventListener('online', notify); window.removeEventListener('offline', notify); };
};
/** Whether this device has a network. The server may still be unreachable. */
export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine);
