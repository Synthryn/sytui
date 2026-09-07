// Source-only Tailwind migration fixture snapshot.
export function DashboardGrid() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <div className="min-h-screen bg-gray-50 p-4 text-gray-900 sm:p-6 lg:p-8 dark:bg-gray-950 dark:text-gray-100">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <span className="text-2xl font-semibold tracking-tight">Overview</span>
            <span className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Tuesday, September 7, 2026
            </span>
          </div>
          <div className="flex gap-3">
            <div className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium shadow-sm hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:border-gray-700 dark:bg-gray-900 dark:hover:bg-gray-800">
              Export
            </div>
            <div className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:hover:bg-indigo-500">
              Add report
            </div>
          </div>
        </div>
        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Total revenue
            </span>
            <span className="mt-2 block text-3xl font-semibold tracking-tight">$48,574</span>
            <span className="mt-3 inline-flex items-center text-sm font-medium text-emerald-600 dark:text-emerald-400">
              ↑ 12.5%{" "}
              <span className="ml-1 font-normal text-gray-500 dark:text-gray-400">
                vs last month
              </span>
            </span>
          </div>
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Active users
            </span>
            <span className="mt-2 block text-3xl font-semibold tracking-tight">8,420</span>
            <span className="mt-3 inline-flex items-center text-sm font-medium text-rose-600 dark:text-rose-400">
              ↓ 2.1%{" "}
              <span className="ml-1 font-normal text-gray-500 dark:text-gray-400">
                vs last month
              </span>
            </span>
          </div>
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Conversion rate
            </span>
            <span className="mt-2 block text-3xl font-semibold tracking-tight">24.8%</span>
            <span className="mt-3 text-sm text-gray-500 dark:text-gray-400">
              Across all channels
            </span>
          </div>
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Open tickets
            </span>
            <span className="mt-2 block text-3xl font-semibold tracking-tight">36</span>
            <span className="mt-3 text-sm text-amber-600 dark:text-amber-400">
              6 need attention
            </span>
          </div>
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 sm:col-span-2 xl:col-span-3 dark:bg-gray-900 dark:ring-white/10">
            <div className="flex items-center justify-between">
              <span className="font-semibold">Revenue performance</span>
              <div className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                Last 30 days
              </div>
            </div>
            <div className="mt-6 h-48 rounded-lg bg-gray-50 p-4 dark:bg-gray-950">
              <span className="text-sm text-gray-500 dark:text-gray-400">Chart placeholder</span>
            </div>
          </div>
          <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <span className="font-semibold">Team activity</span>
            <div className="mt-5 space-y-4">
              <span className="block text-sm text-gray-600 dark:text-gray-300">
                Maya shared a report
              </span>
              <span className="block text-sm text-gray-600 dark:text-gray-300">
                Arjun closed a ticket
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
