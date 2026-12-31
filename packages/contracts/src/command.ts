import { z } from 'zod';

/** What the Command Centre receives. Counts and totals only: no names of people, contact details or single balances. */
export const periods = { today: 'Today', '24h': 'Last 24 hours', '7d': 'Last 7 days', all: 'Whole fest' } as const;
export type Period = keyof typeof periods;
export const snapshotQuery = z.object({
  period: z.enum(Object.keys(periods) as [Period, ...Period[]]).default('today'),
  demo: z.enum(['include', 'exclude']).default('include'),
});
export const searchQuery = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(80) });

/** One bar: IST wall-clock start of the hour, day or week. */
export interface Point { at: string; value: number; count: number }
/** `demo` is how many seeded demo records are in the figures. */
interface Section { demo: number }

export interface PeopleFigures extends Section {
  students: number; guests: number; newStudents: number; newGuests: number; suspended: number;
  guestKinds: { category: string; count: number }[];
  invitationsWaiting: number; openGroups: number; registrations: Point[];
}
export interface TicketFigures extends Section {
  types: { key: string; name: string; onSale: boolean; pricePaise: number | null; quantity: number | null; remaining: number | null; sold: number; soldInPeriod: number; reserved: number; refunded: number; revenuePaise: number }[];
}
export interface ProshowFigures extends Section {
  shows: { id: string; title: string; from: string | null; status: string; isDemo: boolean; goldReserved: number; goldQuota: number; claimed: number; studentQuota: number; claimedInPeriod: number }[];
}
export interface WalletFigures extends Section {
  circulationPaise: number; wallets: number; funded: number; frozen: number; transactions: number;
  cashPaise: number; swdPaise: number; correctedPaise: number; spentPaise: number; refundedPaise: number;
  uncredited: number; uncreditedPaise: number; refundsWaiting: number; openShifts: number;
  refills: Point[]; spending: Point[];
}
export interface SalesFigures extends Section {
  orders: number; revenuePaise: number; refundedPaise: number; refunds: number; byTime: Point[];
  stalls: { id: string; name: string; isDemo: boolean; orders: number; revenuePaise: number; refundedPaise: number }[];
}
export interface StallFigures extends Section {
  open: number; total: number;
  stalls: { id: string; name: string; code: string; status: string; isDemo: boolean; queue: string | null; queueAt: string | null; toPrepare: number; lowItems: number }[];
}
export interface GateFigures extends Section {
  entries: number; people: number; refused: number; offline: number; toReview: number; guardsOnShift: number;
  byCategory: { category: string; count: number }[]; refusals: { reason: string; count: number }[]; footfall: Point[];
  gates: { id: string; name: string; status: string; isDemo: boolean; entries: number; lastHour: number; perMinute: number; limit: number | null; crowd: string | null; crowdAt: string | null; guards: number; lastScanAt: string | null }[];
}
interface EventRow { id: string; title: string; kind: string; organiser: string; venue: string | null; from: string; to: string; isDemo: boolean; workflowId: string | null }
export interface EventFigures extends Section {
  active: EventRow[]; upcoming: EventRow[]; byStatus: { kind: string; status: string; count: number }[];
  /** Entry is counted only where passes are scanned for the event itself. */
  attendance: { id: string; title: string; from: string; isDemo: boolean; saved: number; admitted: number | null }[];
}
export interface RoomFigures extends Section {
  total: number; inUse: number; requested: number; clashes: number; bookings: Point[];
  rooms: { id: string; name: string; kind: string; isDemo: boolean; usedBy: string | null; until: string | null; next: string | null }[];
}
export interface EquipmentFigures extends Section {
  items: number; units: number; available: number; out: number; unusable: number; overdue: number; requested: number;
  low: { id: string; name: string; available: number; total: number; threshold: number; isDemo: boolean }[];
}
export interface WorkFigures extends Section {
  running: number; approvals: number; overdue: number; finishedInPeriod: number;
  teams: { team: string; department: string | null; open: number; approvals: number; overdue: number; escalated: number; done: number }[];
}
export interface HelpFigures extends Section {
  unresolved: number; urgent: number; unassigned: number; opened: number; resolved: number; averageHours: number | null;
  byStatus: { status: string; count: number }[]; byArea: { area: string; count: number; urgent: number }[];
  oldest: { id: string; number: number; category: string; area: string; priority: string; status: string; at: string; isDemo: boolean }[];
}
export interface StayFigures extends Section {
  places: number; occupied: number; arriving: number; waiting: number;
  buildings: { name: string; rooms: number; places: number; occupied: number; isDemo: boolean }[];
}
export interface EmergencyFigures extends Section {
  notices: { id: string; title: string; body: string; kind: string | null; place: string | null; at: string; isDemo: boolean }[];
}
export interface AlertRow { id: string; kind: string; severity: 'info' | 'warning' | 'critical'; message: string; at: string; entityType: string | null; entityId: string | null }

export interface Snapshot {
  /** Every figure was read at this one moment. */
  at: string; from: string; unit: 'hour' | 'day' | 'week'; period: Period; demo: 'include' | 'exclude'; festDay: string | null;
  alerts: AlertRow[];
  people?: PeopleFigures; tickets?: TicketFigures; proshows?: ProshowFigures; wallet?: WalletFigures; sales?: SalesFigures; stalls?: StallFigures;
  gates?: GateFigures; events?: EventFigures; rooms?: RoomFigures; equipment?: EquipmentFigures; work?: WorkFigures; help?: HelpFigures;
  stay?: StayFigures; emergency?: EmergencyFigures;
}
export interface SearchHit { kind: string; title: string; detail: string; link: string; isDemo: boolean }
