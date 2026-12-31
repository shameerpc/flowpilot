export function fieldClassName({
  error,
  hasStartAdornment = false,
  hasEndAdornment = false,
  className = '',
} = {}) {
  return [
    'block h-10 w-full rounded-md border bg-white text-sm text-gray-900 shadow-none transition-colors placeholder:text-gray-400',
    'focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-50 disabled:text-gray-500',
    hasStartAdornment ? 'pl-9' : 'pl-3',
    hasEndAdornment ? 'pr-9' : 'pr-3',
    error
      ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]/15'
      : 'border-gray-300 focus:border-brand-600 focus:ring-brand-600/15',
    className,
  ]
    .filter(Boolean)
    .join(' ');
}
