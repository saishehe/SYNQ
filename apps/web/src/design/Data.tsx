import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';

export interface Column<T> { head: string; cell: (row: T) => ReactNode }

/** A table with its loading, error and empty states. Rows stack on narrow screens. */
export function Table<T>({ query, columns, empty, rowKey }: {
  query: UseQueryResult<T[]>; columns: Column<T>[]; empty: string; rowKey: (row: T) => string | number;
}) {
  if (query.isError) return <p role="alert" className="text-bad">{query.error.message}</p>;
  if (!query.data) return <p className="text-muted">Loading</p>;
  if (!query.data.length) return <p className="border-y border-line py-5 text-muted">{empty}</p>;
  return (
    <table className="w-full border-t border-line text-left text-sm">
      <thead className="max-sm:sr-only">
        <tr className="border-b border-line text-muted">
          {columns.map((c) => <th key={c.head} scope="col" className="py-2 pr-4 font-normal">{c.head}</th>)}
        </tr>
      </thead>
      <tbody>
        {query.data.map((row) => (
          <tr key={rowKey(row)} className="border-b border-line align-top max-sm:block max-sm:py-3">
            {columns.map((c) => (
              <td key={c.head} data-label={c.head} className="py-3 pr-4 max-sm:flex max-sm:justify-between max-sm:gap-4 max-sm:py-1 max-sm:before:text-muted max-sm:before:content-[attr(data-label)]">
                {c.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
