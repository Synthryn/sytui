// Source-only Tailwind migration fixture snapshot.
export function ConfirmationModal() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <overlay
      className="fixed inset-0 z-50 grid place-items-center bg-gray-950/50 p-4 backdrop-blur-sm dark:bg-black/70"
      layer="modal"
    >
      <view className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl ring-1 ring-black/10 dark:bg-gray-900 dark:ring-white/10">
        <view className="flex items-start gap-4">
          <view className="grid size-10 shrink-0 place-items-center rounded-full bg-rose-100 text-rose-600 dark:bg-rose-400/10 dark:text-rose-400">
            !
          </view>
          <view className="min-w-0 flex-1">
            <text className="text-base font-semibold text-gray-900 dark:text-white">
              Delete workspace?
            </text>
            <text className="mt-2 block text-sm leading-6 text-gray-600 dark:text-gray-300">
              This permanently removes the workspace and all of its projects. This action cannot be
              undone.
            </text>
          </view>
          <view className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:hover:bg-gray-800 dark:hover:text-gray-200">
            ×
          </view>
        </view>
        <view className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <view className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800">
            Cancel
          </view>
          <view className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-rose-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 dark:hover:bg-rose-500">
            Delete workspace
          </view>
        </view>
      </view>
    </overlay>
  );
}
