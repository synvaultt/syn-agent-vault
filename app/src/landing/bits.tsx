/** The "wall of locks": the Syn symbol tiled as a faded background pattern. */
export function Locks({ className = "", id }: { className?: string; id: string }) {
  return (
    <svg className={`pointer-events-none absolute inset-0 w-full h-full ${className}`} aria-hidden="true">
      <defs>
        <pattern id={id} width="108" height="108" patternUnits="userSpaceOnUse">
          <rect x="49" y="18" width="10" height="15" fill="var(--dim-bar)" />
          <rect x="49" y="75" width="10" height="15" fill="var(--dim-bar)" />
          <line x1="31" y1="34" x2="77" y2="72" stroke="var(--dim-bar)" strokeWidth="10" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

export function Arrow({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}
