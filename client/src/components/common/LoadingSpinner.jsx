export default function LoadingSpinner({ label = 'Loading...', fullScreen = false, size = 'md' }) {
  const sizes = {
    sm: 'h-4 w-4 border-2',
    md: 'h-7 w-7 border-2',
    lg: 'h-10 w-10 border-2',
  };

  const spinner = (
    <div className="flex items-center gap-3 text-gray-500" role="status" aria-live="polite">
      <span
        className={`inline-block animate-spin rounded-full border-gray-200 border-t-brand-600 ${sizes[size] || sizes.md}`}
        aria-hidden="true"
      />
      {label ? <span className="text-sm">{label}</span> : null}
    </div>
  );

  if (!fullScreen) return spinner;

  return <div className="flex min-h-[100vh] w-full items-center justify-center bg-gray-50 p-6">{spinner}</div>;
}
