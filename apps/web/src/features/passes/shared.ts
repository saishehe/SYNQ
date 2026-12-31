import type { ScanReason } from '@atmos/contracts';

export const categoryNames: Record<string, string> = { student: 'Student', silver: 'Silver', gold: 'Gold', performer: 'Performer', artist: 'Artist', vip: 'VIP', visitor: 'Visitor' };

/** What the guard should understand, and say to the person. */
export const reasonText: Record<ScanReason, string> = {
  malformed: 'This is not an ATMOS pass',
  unknown_key: 'This pass was not issued by this fest, or its key was withdrawn',
  bad_signature: 'This code is not genuine',
  token_expired: 'This code is old. Ask them to open the live pass in the app, not a screenshot',
  pass_expired: 'This pass is over',
  wrong_day: 'This pass is for another day',
  wrong_event: 'This gate is not admitting this kind of pass now',
  not_on_list: 'This pass is not on the list for this gate. Send them to the help counter',
  revoked: 'This pass was withdrawn. Send them to the help counter',
  superseded: 'This pass was moved to another phone. Ask them to open it there',
  wrong_gate: 'This pass is for another gate',
  gate_closed: 'This gate is closed',
  outside_hours: 'Entry here is not open at this time',
  entry_limit: 'All entries on this pass are used',
  too_soon: 'It is too soon to enter again',
  no_list: 'This phone has no valid gate list and no connection. Send them to the help counter',
};
