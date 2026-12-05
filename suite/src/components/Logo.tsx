export function Logo({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-primary" />
        <path d="M9 23 16 8l7 15M11.8 17.5h8.4" fill="none" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {!compact && (
        <span className="flex items-baseline gap-2">
          <span className="text-section font-bold tracking-wide">ARGES</span>
          <span className="text-meta text-muted">Agency Suite</span>
        </span>
      )}
    </div>
  );
}
