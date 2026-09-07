// Source-only Tailwind migration fixture snapshot.
export function ProseTable() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <view className="prose prose-slate max-w-none dark:prose-invert">
      <text className="text-2xl font-semibold tracking-tight">Release notes</text>
      <text className="mt-2 text-sm text-gray-500 dark:text-gray-400">
        A compact table next to long-form product copy.
      </text>
      <view className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-3">
        <view className="space-y-4 lg:col-span-1">
          <text className="text-base font-semibold">What changed</text>
          <text className="text-sm leading-6 text-gray-600 dark:text-gray-300">
            This release improves keyboard navigation, reduces startup work, and adds an export
            workflow for teams.
          </text>
          <text className="text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300">
            Read the full changelog →
          </text>
        </view>
        <view className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800 lg:col-span-2">
          <view className="min-w-full divide-y divide-gray-300 dark:divide-white/10">
            <view className="grid grid-cols-3 bg-gray-50 px-3 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              <text>Feature</text>
              <text>Status</text>
              <text>Owner</text>
            </view>
            <view className="grid grid-cols-3 items-center px-3 py-4 text-sm hover:bg-gray-50 dark:hover:bg-white/5">
              <text className="font-medium text-gray-900 dark:text-white">Keyboard routes</text>
              <text className="inline-flex w-fit rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-400">
                Shipped
              </text>
              <text className="text-gray-500 dark:text-gray-400">Maya</text>
            </view>
            <view className="grid grid-cols-3 items-center px-3 py-4 text-sm hover:bg-gray-50 dark:hover:bg-white/5">
              <text className="font-medium text-gray-900 dark:text-white">CSV export</text>
              <text className="inline-flex w-fit rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 dark:bg-amber-400/10 dark:text-amber-400">
                In review
              </text>
              <text className="text-gray-500 dark:text-gray-400">Arjun</text>
            </view>
            <view className="grid grid-cols-3 items-center px-3 py-4 text-sm hover:bg-gray-50 dark:hover:bg-white/5">
              <text className="font-medium text-gray-900 dark:text-white">Saved filters</text>
              <text className="inline-flex w-fit rounded-full bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                Planned
              </text>
              <text className="text-gray-500 dark:text-gray-400">Lin</text>
            </view>
          </view>
        </view>
      </view>
    </view>
  );
}
