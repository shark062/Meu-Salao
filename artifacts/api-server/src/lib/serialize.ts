/** Serializadores públicos — nunca expõem passwordHash/tokenHash. */
import type { usersTable } from '@workspace/db';
import { toDateOnly } from './dates.js';

export type UserRow = typeof usersTable.$inferSelect;

export interface PublicUser {
  id: number;
  name: string;
  email: string;
  role: UserRow['role'];
  phone: string | null;
  whatsapp: string | null;
  birthDate: string | null;
  avatarUrl: string | null;
  mustChangePassword: boolean;
  createdAt: Date;
}

export function publicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
    whatsapp: user.whatsapp,
    birthDate: toDateOnly(user.birthDate),
    avatarUrl: user.avatarUrl,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
  };
}
