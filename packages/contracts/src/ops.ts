import { z } from 'zod';
import { email } from './auth.ts';
import { passCategories, scanReasons } from './pass.ts';

const id = z.uuid();
const at = z.iso.datetime({ offset: true });
const text = (max = 200) => z.string().trim().min(1, 'Required').max(max);
const optional = (max = 500) => z.string().trim().max(max).optional();
const count = z.number().int().min(0).max(100_000);
const positive = z.number().int().positive().max(100_000);
const range = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ from: at, to: at, ...shape })
  .refine((v) => Date.parse((v as { to: string }).to) > Date.parse((v as { from: string }).from),
    { message: 'Must end after it starts', path: ['to'] });
const team = { teamKind: z.enum(['self', 'department', 'club']), teamId: id.optional() };

export const categories = passCategories;
export const level = z.enum(['low', 'moderate', 'high']);

// Rooms and equipment
/** A numbered place on the campus map, such as B12 */
export const placeKey = z.string().regex(/^[A-Z]\d{2}$/, 'Choose a place on the map');
export const spaceBody = z.strictObject({ place: placeKey.optional(), name: text(80), kind: z.enum(['room', 'auditorium', 'ground', 'other']), capacity: positive });
export const spacePatch = z.strictObject({ /** null takes it off the map */ place: placeKey.nullable().optional(), name: text(80).optional(), capacity: positive.optional(), active: z.boolean().optional() });
export const reservationBody = range({ spaceId: id, purpose: text(), headcount: positive, equipment: optional(), ...team });
export const decisionBody = z.strictObject({ decision: z.enum(['approve', 'reject']), note: optional() });
export const messageBody = z.strictObject({ body: text(1000) });
export const resourceBody = z.strictObject({ name: text(80), category: text(40), totalQuantity: count, lowStockThreshold: count });
export const resourcePatch = resourceBody.partial();
export const resourceRequestBody = range({ resourceId: id, quantity: positive, eventId: id.optional(), ...team });
export const incidentBody = z.strictObject({ kind: z.enum(['damaged', 'missing']), quantity: positive, notes: optional() });

// Gates
export const gateBody = z.strictObject({ place: placeKey.optional(), name: text(80), categories: z.array(z.enum(categories)).min(1, 'Choose at least one'), congestionPerMinute: positive.optional() });
export const gatePatch = z.strictObject({ place: placeKey.nullable().optional(), name: text(80).optional(), categories: z.array(z.enum(categories)).min(1).optional(), status: z.enum(['open', 'closed']).optional(),
  /** null removes the limit */
  congestionPerMinute: positive.nullable().optional() });
/** Walking routes DOSH keeps for certain passes, usually during a pro-show */
export const routeRuleBody = range({ name: text(80), categories: z.array(z.enum(categories)).min(1, 'Choose at least one'),
  paths: z.array(z.string().regex(/^[A-Z0-9]{1,14}~[A-Z0-9]{1,14}$/)).min(1, 'Choose a route').max(400) });
export const scannerGroupBody = z.strictObject({ name: text(60) });
export const festDayBody = range({ label: text(40) });
export const windowBody = range({ gateId: id, festDayId: id, eventId: id.optional() });
export const policyBody = z.strictObject({ name: text(60), maxEntries: z.number().int().min(1).max(100), reentryAllowed: z.boolean(), minGapMinutes: count })
  .refine((v) => v.reentryAllowed || v.maxEntries === 1, { message: 'Allow re-entry to permit more than one entry', path: ['maxEntries'] });
export const assignmentBody = range({ guardId: id, scannerGroupId: id });
export const crowdBody = z.strictObject({ gateId: id.optional(), spaceId: id.optional(), level })
  .refine((v) => !v.gateId !== !v.spaceId, { message: 'Choose a gate or a place', path: ['gateId'] });
export const scheduleBody = range({ kind: text(30), title: text(120), gateId: id.optional() });

// Wallet
export const refillBody = z.strictObject({
  id, account: text(254), amountPaise: z.number().int().positive().max(1_000_000, 'At most ₹10,000 at once'),
  method: z.enum(['cash', 'swd']), capturedAt: at, capturedOffline: z.boolean(),
  receiptCode: z.string().regex(/^R-[A-Z0-9]{8}$/).optional(),
});
export const shiftOpenBody = z.strictObject({ openingFloatPaise: z.number().int().min(0).max(100_000_000) });
export const shiftCloseBody = z.strictObject({ countedPaise: z.number().int().min(0).max(1_000_000_000) });
export const reasonBody = z.strictObject({ reason: text(500) });
export const resolveRefillBody = z.strictObject({ account: text(254) });

// Events
const eventShape = { title: text(120), description: optional(3000), spaceId: id.optional(), posterId: id.optional() };
export const eventBody = range(eventShape);
export const proshowBody = range({ ...eventShape, goldEligible: z.boolean(), needsWallet: z.boolean() });
export const reviewBody = z.strictObject({ decision: z.enum(['approve', 'changes', 'reject']), note: optional() });
export const requirementBody = z.strictObject({ kind: z.enum(['venue', 'equipment', 'security', 'gate', 'eligibility', 'other']), details: text(500), quantity: positive.optional() });
export const performerBody = z.strictObject({ name: text(100), arrivesAt: at.optional(), departsAt: at.optional() });
export const quotaBody = z.strictObject({ venueLimit: positive, goldQuota: count, studentQuota: count })
  .refine((v) => v.goldQuota + v.studentQuota <= v.venueLimit, { message: 'Quotas exceed the venue limit', path: ['studentQuota'] });

// Vendors
export const stallItemBody = z.strictObject({ name: text(80), pricePaise: z.number().int().positive().max(10_000_000),
  stock: count.nullable().optional(), lowStockThreshold: count.nullable().optional() });
export const stallItemPatch = stallItemBody.partial().extend({ available: z.boolean().optional() });
export const vendorScheduleBody = range({ kind: z.enum(['open', 'break', 'menu', 'setup', 'dismantling']), note: optional(200) });
export const queueBody = z.strictObject({ level, peopleWaiting: count.optional() });

// Payments
export const payAmount = z.number().int().positive();
const lines = z.array(z.strictObject({ itemId: id, quantity: z.number().int().min(1).max(20) })).min(1, 'Choose at least one item').max(30)
  .refine((v) => new Set(v.map((l) => l.itemId)).size === v.length, 'Each item can appear once');
export const vendorQuoteBody = z.strictObject({ items: lines });
export const attendeeQuoteBody = z.strictObject({ stallCode: z.string().trim().min(1).max(40), items: lines });
/** The attendee repeats the exact amount they saw. `key` is made once per approval, so a retry cannot charge twice. */
export const confirmPaymentBody = z.strictObject({ key: id, amountPaise: payAmount, password: z.string().max(200).optional() });
export const orderStatusBody = z.strictObject({ status: z.enum(['ready', 'collected']) });

// Attendee
export const saveBody = z.strictObject({ remindMinutes: z.number().int().min(0).max(1440).optional() });

// Accommodation
export const unitBody = z.strictObject({ buildingName: text(100), roomLabel: text(40), capacity: positive, instructions: optional(1000) });
export const allocationBody = range({ unitId: id, guestId: id });

// Bulletin and helpdesk
export const bulletinCategories = ['general', 'department', 'event_change', 'artist', 'venue_change', 'food', 'instructions'] as const;
export const bulletinBody = z.strictObject({
  category: z.enum(bulletinCategories), title: text(140), body: text(3000), urgent: z.boolean(),
  audience: z.enum(['public', 'department']), departmentId: id.optional(),
});
export const emergencyBody = z.strictObject({
  kind: z.enum(['general', 'gate_closure', 'venue_change', 'crowd_diversion', 'medical']),
  title: text(140), body: text(2000), gateId: id.optional(), spaceId: id.optional(),
}).refine((v) => v.kind !== 'gate_closure' || v.gateId, { message: 'Choose the gate to close', path: ['gateId'] });
export const ticketCategories = ['lost_found', 'accommodation', 'room', 'wallet', 'registration', 'event', 'security', 'general'] as const;
export const priorities = ['low', 'normal', 'high', 'urgent'] as const;
export const ticketBody = z.strictObject({
  category: z.enum(ticketCategories), subject: text(140), description: text(3000),
  priority: z.enum(priorities), eventId: id.optional(), attachmentId: id.optional(),
});
export const commentBody = z.strictObject({ body: text(2000), internal: z.boolean().optional() });
export const ticketPatch = z.strictObject({
  status: z.enum(['open', 'in_progress', 'waiting', 'resolved', 'closed']).optional(),
  priority: z.enum(priorities).optional(), resolution: optional(2000),
});

// Tickets, groups and invitations
export const ticketKinds = ['silver', 'gold'] as const;
export const ticketTypePatch = z.strictObject({
  pricePaise: z.number().int().min(0).max(100_000_000), quantity: count, onSale: z.boolean(), refundCutoffHours: z.number().int().min(0).max(8760),
});
/** For yourself, or for members of a group you lead */
export const ticketOrderBody = z.strictObject({ type: z.enum(ticketKinds), groupId: id.optional(), memberIds: z.array(id).min(1).max(200).optional() })
  .refine((v) => !v.groupId === !v.memberIds, { message: 'Choose who the tickets are for', path: ['memberIds'] });
/** `simulateFailure` stands in for a declined card, because the payment itself is mock. */
export const ticketPayBody = z.strictObject({ amountPaise: z.number().int().min(0), simulateFailure: z.boolean().optional() });
/** `refund` repeats what the buyer was shown, so nobody cancels expecting money they will not get. */
export const ticketCancelBody = z.strictObject({ refund: z.boolean() });
export const groupBody = z.strictObject({ kind: z.enum(['group', 'school']), name: text(100) });
export const groupMembersBody = z.strictObject({ names: z.array(text(100)).min(1, 'Add at least one name').max(200) });
export const invitationBody = z.strictObject({
  name: text(100), email, category: z.enum(['performer', 'artist', 'vip', 'visitor']), dayIds: z.array(id).min(1, 'Choose at least one day').max(30),
  eventId: id.optional(), needsAccommodation: z.boolean(), note: optional(1000),
});

// Passes and scanning
/** Without `move`, a pass already open on another phone stays there. */
export const activateBody = z.strictObject({ publicKey: z.string().regex(/^[\w-]{87}$/), move: z.boolean().optional() });
export const passGroupsBody = z.strictObject({ scannerGroupIds: z.array(id).max(50) });
export const entryRuleBody = z.strictObject({ eventId: id.nullable(), category: z.enum(categories).nullable(), /** Null: back to one entry */ policyId: id.nullable() });
export const scannerBody = z.strictObject({ name: text(60) });
export const scanBody = z.strictObject({ scanId: id, deviceId: id, credential: z.string().max(100), scannerGroupId: id, code: z.string().max(4000) });

// Offline scanning
export const gateListBody = z.strictObject({ deviceId: id, credential: z.string().max(100), scannerGroupId: id });
export const SYNC_BATCH = 50;
/** What a phone decided without the server. One bad record must not block the rest, so each gets its own answer. */
export const syncBody = z.strictObject({
  deviceId: id, credential: z.string().max(100),
  scans: z.array(z.strictObject({
    scanId: id, scannerGroupId: id, listId: id.nullable(), windowId: id.nullable(), code: z.string().max(600), accepted: z.boolean(),
    reason: z.enum(scanReasons).nullable(), scannedAt: z.iso.datetime(),
  }).refine((s) => s.accepted === (s.reason === null), { message: 'A refusal needs a reason', path: ['reason'] })).min(1).max(SYNC_BATCH),
});
export type SyncOutcome = { scanId: string; outcome: 'created' | 'duplicate' | 'rejected'; message?: string };
