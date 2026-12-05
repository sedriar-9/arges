import { browser } from 'wxt/browser';

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <img src={browser.runtime.getURL('/logo.png')} alt="" className="size-8 shrink-0 rounded-[7px]" width={32} height={32} />
      {!compact && (
        <span className="flex items-baseline gap-2">
          <span className="text-section font-bold tracking-wide">ARGES</span>
          <span className="text-meta text-muted">Agency Suite</span>
        </span>
      )}
    </div>
  );
}
