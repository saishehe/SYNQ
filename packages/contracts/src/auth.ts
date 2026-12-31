import { z } from 'zod';
import type { Permission, Role } from './permissions.ts';

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address'));
export const password = z.string().min(10, 'Use at least 10 characters').max(128);
const fullName = z.string().trim().min(2, 'Enter your full name').max(100);
const phone = z.string().trim().regex(/^\+?[0-9 ]{7,16}$/, 'Enter a valid phone number').optional();
const title = z.string().trim().max(80).optional();
const uuid = z.uuid();

export const registerStudentBody = z.strictObject({
  email, password, fullName, phone,
  studentId: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,20}$/, 'Use 6 to 20 letters and digits'),
});
export const registerGuestBody = z.strictObject({
  email, password, fullName, phone, organisation: z.string().trim().max(100).optional(),
});
export const loginBody = z.strictObject({ email, password: z.string().min(1).max(128) });
export const profileBody = z.strictObject({ fullName, phone: phone.or(z.literal('')) });
export const passwordBody = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: password });

export const staffAccountBody = z.strictObject({ email, fullName, phone });
export const vendorBody = z.strictObject({
  email, fullName, phone,
  stallName: z.string().trim().min(2).max(80),
  stallCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'Use 2 to 12 letters, digits or hyphens'),
});
export const userStatusBody = z.strictObject({ status: z.enum(['active', 'suspended']) });
export const vendorStatusBody = z.strictObject({ status: z.enum(['active', 'paused', 'closed']).optional(), /** null: with the other fest stalls */ place: z.string().regex(/^[A-Z]\d{2}$/).nullable().optional() })
  .refine((v) => v.status !== undefined || v.place !== undefined, 'Nothing to change');
export const clubBody = z.strictObject({ name: z.string().trim().min(2).max(80), description: z.string().trim().max(500).optional() });
export const membershipBody = z.strictObject({
  kind: z.enum(['department', 'club']), targetId: uuid, userId: uuid, title, permissions: z.array(z.string()).max(60),
});
export const membershipPermissionsBody = z.strictObject({ permissions: z.array(z.string()).max(60) });
export const areaOwnerBody = z.strictObject({ departmentId: uuid.nullable(), userId: uuid.nullable() });

export const menuItemBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  pricePaise: z.number().int().positive().max(10_000_000),
});
export const menuItemPatch = menuItemBody.partial().extend({ available: z.boolean().optional() });

export interface Membership { id: string; name: string; permissions: Permission[] }
export interface Me {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  phone: string | null;
  studentId: string | null;
  role: Role;
  mustChangePassword: boolean;
  /** Platform-wide permissions. Department and club permissions are listed per membership. */
  permissions: Permission[];
  departments: (Membership & { key: string })[];
  clubs: Membership[];
  areas: { key: string; name: string }[];
  vendor: { name: string; stallCode: string } | null;
}
export interface Session { accessToken: string; me: Me }
