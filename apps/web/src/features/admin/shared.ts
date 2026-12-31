import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '../../lib/api.ts';

export const useGet = <T,>(path: string) => useQuery({ queryKey: [path], queryFn: () => request<T>('GET', path) });

/** Runs a change, then reloads everything it may have affected. */
export function useChange() {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (v: { method: string; path: string; body?: unknown }) => request<unknown>(v.method, v.path, v.body),
    onSettled: () => client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' }),
  });
  return {
    /** For buttons: the message is shown through `error`, so nothing is thrown. */
    act: (method: string, path: string, body?: unknown) => mutation.mutateAsync({ method, path, body }).then(() => true, () => false),
    run: <T,>(method: string, path: string, body?: unknown) => mutation.mutateAsync({ method, path, body }) as Promise<T>,
    error: mutation.error?.message,
    busy: mutation.isPending,
  };
}

export interface User { id: string; email: string; fullName: string; role: string; studentId: string | null; status: string; isDemo: boolean }
export interface Department { id: string; key: string; name: string; grantable: string[] }
export interface Departments { departments: Department[]; clubGrantable: string[]; descriptions: Record<string, string> }
export const roleNames: Record<string, string> = { super_admin: 'Super Admin', student: 'Student', guest: 'Guest', vendor: 'Vendor', guard: 'Guard' };
