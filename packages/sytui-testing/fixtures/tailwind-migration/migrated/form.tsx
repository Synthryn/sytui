// Source-only Tailwind migration fixture snapshot.
export function ProfileForm() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <view className="mx-auto max-w-2xl space-y-8 rounded-2xl bg-white p-8 shadow-sm ring-1 ring-gray-900/5 dark:bg-gray-900 dark:ring-white/10">
      <view>
        <text className="text-xl font-semibold tracking-tight text-gray-900 dark:text-white">
          Profile settings
        </text>
        <text className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Keep your contact details up to date.
        </text>
      </view>
      <view className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <view className="sm:col-span-2">
          <text className="block text-sm font-medium leading-6 text-gray-900 dark:text-gray-100">
            Full name
          </text>
          <input
            className="mt-2 block w-full rounded-lg border-0 bg-white px-3 py-2 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 disabled:cursor-not-allowed disabled:bg-gray-100 dark:bg-gray-800 dark:text-white dark:ring-gray-700 dark:placeholder:text-gray-500 dark:disabled:bg-gray-950"
            value="Olivia Rhye"
          />
        </view>
        <view>
          <text className="block text-sm font-medium leading-6 text-gray-900 dark:text-gray-100">
            Email
          </text>
          <input
            className="mt-2 block w-full rounded-lg border-0 bg-white px-3 py-2 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 invalid:border-pink-500 invalid:text-pink-600 focus:ring-2 focus:ring-indigo-600 dark:bg-gray-800 dark:text-white dark:ring-gray-700 dark:invalid:border-pink-400"
            value="olivia@example.com"
          />
        </view>
        <view>
          <text className="block text-sm font-medium leading-6 text-gray-900 dark:text-gray-100">
            Timezone
          </text>
          <view className="mt-2 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700 ring-1 ring-inset ring-gray-300 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:bg-gray-800 dark:text-gray-200 dark:ring-gray-700 dark:hover:bg-gray-700">
            Pacific Time
            <text className="text-gray-400">⌄</text>
          </view>
        </view>
        <view className="sm:col-span-2">
          <text className="block text-sm font-medium leading-6 text-gray-900 dark:text-gray-100">
            About
          </text>
          <input
            className="mt-2 block min-h-28 w-full rounded-lg border-0 bg-white px-3 py-2 text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 placeholder:text-gray-400 focus:ring-2 focus:ring-inset focus:ring-indigo-600 dark:bg-gray-800 dark:text-white dark:ring-gray-700 dark:placeholder:text-gray-500"
            value="Product designer and systems thinker."
          />
          <text className="mt-2 block text-xs text-gray-500 dark:text-gray-400">
            Brief description for your profile.
          </text>
        </view>
      </view>
      <view className="flex items-center justify-end gap-3 border-t border-gray-100 pt-6 dark:border-gray-800">
        <view className="rounded-lg px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-gray-200 dark:hover:bg-gray-800">
          Cancel
        </view>
        <view className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50">
          Save changes
        </view>
      </view>
    </view>
  );
}
