import { scansIn } from './gateStore.ts';
import { queued } from './refillQueue.ts';

/** How many of this person's records exist only on this device. */
export const unsent = async (userId: string) =>
  (await scansIn('waiting')).filter((s) => s.userId === userId).length + (await queued(userId)).length;
