// Source-only Tailwind migration fixture snapshot.
export function DashboardGrid() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <view className="min-h-screen bg-gray-50 p-4 text-gray-900 sm:p-6 lg:p-8 dark:bg-gray-950 dark:text-gray-100">
      <view className="mx-auto max-w-7xl">
        <view className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <view>
            <text className="text-2xl font-semibold tracking-tight">Overview</text>
            <text className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Tuesday, September 7, 2026
            </text>
          </view>
          <view className="flex gap-3">
            <view className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium shadow-sm hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:border-gray-700 dark:bg-gray-900 dark:hover:bg-gray-800">
              Export
            </view>
            <view className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:hover:bg-indigo-500">
              Add report
            </view>
          </view>
        </view>
        <view className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4">
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <text className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Total revenue
            </text>
            <text className="mt-2 block text-3xl font-semibold tracking-tight">$48,574</text>
            <text className="mt-3 inline-flex items-center text-sm font-medium text-emerald-600 dark:text-emerald-400">
              ↑ 12.5%{" "}
              <text className="ml-1 font-normal text-gray-500 dark:text-gray-400">
                vs last month
              </text>
            </text>
          </view>
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <text className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Active users
            </text>
            <text className="mt-2 block text-3xl font-semibold tracking-tight">8,420</text>
            <text className="mt-3 inline-flex items-center text-sm font-medium text-rose-600 dark:text-rose-400">
              ↓ 2.1%{" "}
              <text className="ml-1 font-normal text-gray-500 dark:text-gray-400">
                vs last month
              </text>
            </text>
          </view>
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <text className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Conversion rate
            </text>
            <text className="mt-2 block text-3xl font-semibold tracking-tight">24.8%</text>
            <text className="mt-3 text-sm text-gray-500 dark:text-gray-400">
              Across all channels
            </text>
          </view>
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <text className="text-sm font-medium text-gray-500 dark:text-gray-400">
              Open tickets
            </text>
            <text className="mt-2 block text-3xl font-semibold tracking-tight">36</text>
            <text className="mt-3 text-sm text-amber-600 dark:text-amber-400">
              6 need attention
            </text>
          </view>
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 sm:col-span-2 xl:col-span-3 dark:bg-gray-900 dark:ring-white/10">
            <view className="flex items-center justify-between">
              <text className="font-semibold">Revenue performance</text>
              <view className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                Last 30 days
              </view>
            </view>
            <view className="mt-6 h-48 rounded-lg bg-gray-50 p-4 dark:bg-gray-950">
              <text className="text-sm text-gray-500 dark:text-gray-400">Chart placeholder</text>
            </view>
          </view>
          <view className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
            <text className="font-semibold">Team activity</text>
            <view className="mt-5 space-y-4">
              <text className="block text-sm text-gray-600 dark:text-gray-300">
                Maya shared a report
              </text>
              <text className="block text-sm text-gray-600 dark:text-gray-300">
                Arjun closed a ticket
              </text>
            </view>
          </view>
        </view>
      </view>
    </view>
  );
}
