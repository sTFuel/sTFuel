import type { ReactNode } from 'react';

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  empty: ReactNode;
}

/** A table from the md breakpoint up. On phones each row becomes a list of label and value pairs. */
function DataTable<T>({ columns, rows, rowKey, loading = false, empty }: DataTableProps<T>) {
  if (loading || rows.length === 0) {
    return <div className="px-4 py-10 text-center text-text-secondary-dark">{loading ? 'Loading...' : empty}</div>;
  }

  return (
    <>
      <ul className="divide-y divide-border-dark/50 md:hidden">
        {rows.map((row) => (
          <li key={rowKey(row)} className="p-4">
            <dl className="space-y-2 text-sm">
              {columns.map((column) => (
                <div key={column.header} className="flex items-center justify-between gap-4">
                  <dt className="text-text-secondary-dark">{column.header}</dt>
                  <dd className="min-w-0 text-right text-white">{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="bg-background-dark text-text-secondary-dark">
            <tr>
              {columns.map((column) => (
                <th key={column.header} scope="col" className="px-6 py-3 font-medium">{column.header}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-dark/50">
            {rows.map((row) => (
              <tr key={rowKey(row)} className="hover:bg-background-dark/50">
                {columns.map((column) => (
                  <td key={column.header} className="whitespace-nowrap px-6 py-4 text-white">{column.cell(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default DataTable;
