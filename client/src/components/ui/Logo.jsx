const SIZES = {
  sm: 'h-7 w-7 rounded-[6px]',
  md: 'h-8 w-8 rounded-md',
  lg: 'h-10 w-10 rounded-md',
};

export function LogoMark({ size = 'md', className = '' }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-brand-600 text-white ${SIZES[size] || SIZES.md} ${className}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-[62%] w-[62%]" fill="none" aria-hidden="true">
        <path
          d="M6 6.5L11.5 12L6 17.5M12.5 6.5L18 12L12.5 17.5"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export default function Logo({ size = 'md', dark = false, className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark size={size} />
      <span
        className={`text-[17px] font-semibold tracking-tight ${
          dark ? 'text-white' : 'text-gray-900'
        }`}
      >
        FlowPilot
      </span>
    </span>
  );
}
