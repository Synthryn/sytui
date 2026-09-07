// Source-only Tailwind migration fixture snapshot.
export function ResponsiveCardProfile() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <view className="mx-auto flex max-w-sm flex-col overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-black/5 sm:max-w-2xl sm:flex-row dark:bg-gray-800 dark:ring-white/10">
      <view className="relative shrink-0">
        <view className="h-48 w-full bg-gray-200 object-cover sm:h-auto sm:w-48 dark:bg-gray-700" />
        <text className="absolute left-3 top-3 rounded-full bg-white/90 px-2 py-1 text-xs font-medium text-gray-700 shadow-sm dark:bg-gray-900/90 dark:text-gray-200">
          Available
        </text>
      </view>
      <view className="min-w-0 flex-1 p-6 sm:p-8">
        <view className="flex items-start justify-between gap-4">
          <view className="min-w-0">
            <text className="truncate text-xl font-semibold tracking-tight text-gray-900 dark:text-white">
              Olivia Rhye
            </text>
            <text className="mt-1 text-sm text-gray-500 dark:text-gray-400">Product Designer</text>
          </view>
          <view className="rounded-lg p-2 text-gray-400 hover:bg-gray-50 hover:text-gray-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:hover:bg-gray-700 dark:hover:text-gray-200">
            <text className="sr-only">More options</text>
            <text className="text-lg leading-none">•••</text>
          </view>
        </view>
        <text className="mt-4 line-clamp-2 text-sm leading-6 text-gray-600 dark:text-gray-300">
          Building thoughtful experiences for teams that care about their craft.
        </text>
        <view className="mt-6 flex flex-wrap gap-2">
          <text className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-400/10 dark:text-indigo-300">
            Design systems
          </text>
          <text className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
            Remote
          </text>
        </view>
        <view className="mt-6 flex items-center justify-between border-t border-gray-100 pt-4 text-sm dark:border-gray-700">
          <text className="text-gray-500 dark:text-gray-400">San Francisco, CA</text>
          <text className="font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300">
            View profile →
          </text>
        </view>
      </view>
    </view>
  );
}
