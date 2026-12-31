import { AlertCircle, RefreshCw } from 'lucide-react';
import Button from '../ui/Button';

export default function ErrorState({
  title = 'Something went wrong',
  message = 'An unexpected error occurred. Please try again.',
  onRetry,
  retryLabel = 'Try again',
  icon: Icon = AlertCircle,
  tone = 'error',
}) {
  const isNeutral = tone === 'neutral';

  return (
    <div
      role={isNeutral ? undefined : 'alert'}
      className={`rounded-lg border p-5 ${
        isNeutral ? 'border-gray-200 bg-white' : 'border-red-200 bg-red-50/50'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`mt-0.5 rounded-md p-1.5 ${
            isNeutral ? 'bg-gray-100 text-gray-500' : 'bg-red-100 text-[#DC2626]'
          }`}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
          <p className="mt-1 text-sm text-gray-600">{message}</p>
          {onRetry ? (
            <div className="mt-4">
              <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onRetry}>
                {retryLabel}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
