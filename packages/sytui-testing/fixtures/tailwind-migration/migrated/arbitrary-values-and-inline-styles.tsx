// Source-only Tailwind migration fixture snapshot.
export function ArbitraryValuesAndInlineStyles() {
  // @ts-expect-error -- source-only fixture preserves browser Tailwind props.
  // oxlint-disable-next-line typescript/no-unsafe-return -- source-only fixture preserves browser Tailwind props.
  return (
    <view className="w-[calc(100%-2rem)] max-w-[72rem] bg-[#316ff6] p-[clamp(1rem,3vw,3rem)] text-[13px] leading-[1.15] text-white [mask-type:luminance] [--brand:theme(colors.indigo.500)]">
      <view className="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-[18px]">
        <view className="rounded-[22px] border border-white/20 bg-white/[0.08] p-6 shadow-[0_18px_50px_-24px_rgba(15,23,42,0.8)] before:content-[''] hover:[&>svg]:stroke-white data-[state=open]:opacity-100">
          <text className="text-[color:var(--brand)]">Arbitrary values stay literal</text>
          <text className="mt-2 block text-white/75">
            No utility token is renamed during migration.
          </text>
        </view>
        <view className="rounded-[22px] border border-white/20 bg-white/[0.08] p-6 transition-[transform,opacity] duration-[180ms] ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-1 focus-within:ring-2 focus-within:ring-white/80">
          <text className="block font-mono text-[11px] uppercase tracking-[0.18em] text-white/60">
            Inline style object
          </text>
          <view
            style={{
              color: "#f8fafc",
              backgroundColor: "rgb(15 23 42 / 0.24)",
              "--brand": "#a5b4fc",
            }}
            className="mt-4 rounded-lg p-4"
          >
            <text>CSS object values remain normal CSS.</text>
          </view>
        </view>
        <view
          style="border: 1px solid rgba(255,255,255,.24); background: linear-gradient(135deg, #312e81, #1e1b4b);"
          className="rounded-[22px] p-6 text-white shadow-[0_10px_30px_rgba(15,23,42,0.24)]"
        >
          <text className="block font-mono text-[11px] uppercase tracking-[0.18em] text-white/60">
            Inline style string
          </text>
          <text className="mt-4 block text-sm text-white/80">
            String styles are retained alongside class utilities.
          </text>
        </view>
      </view>
    </view>
  );
}
