const BASE_CLASSES =
  'inline-flex items-center justify-center font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap select-none';

const VARIANT_CLASSES = {
  primary:
    'bg-brand-600 text-white border border-brand-600 hover:bg-brand-700 hover:border-brand-700 active:bg-brand-800 focus-visible:ring-brand-600/40',
  secondary:
    'bg-white text-gray-700 border border-gray-300 hover:bg-gray-50 hover:text-gray-900 focus-visible:ring-gray-400/40',
  ghost:
    'bg-transparent text-gray-600 border border-transparent hover:bg-gray-100 hover:text-gray-900 focus-visible:ring-gray-400/40',
  danger:
    'bg-[#DC2626] text-white border border-[#DC2626] hover:bg-[#B91C1C] hover:border-[#B91C1C] focus-visible:ring-[#DC2626]/40',
  dangerGhost:
    'bg-transparent text-[#DC2626] border border-transparent hover:bg-red-50 focus-visible:ring-[#DC2626]/30',
  dark:
    'bg-gray-900 text-white border border-gray-900 hover:bg-gray-800 focus-visible:ring-gray-900/40',
};

const SIZE_CLASSES = {
  sm: 'h-8 px-2.5 text-xs gap-1.5',
  md: 'h-9 px-3.5 text-sm gap-2',
  lg: 'h-10 px-4 text-sm gap-2',
};

export function buttonVariants({ variant = 'primary', size = 'md', className = '' } = {}) {
  return [
    BASE_CLASSES,
    VARIANT_CLASSES[variant] || VARIANT_CLASSES.primary,
    SIZE_CLASSES[size] || SIZE_CLASSES.md,
    className,
  ]
    .filter(Boolean)
    .join(' ');
}
