import StatusBadge from '../common/StatusBadge';

export default function UsageBar({ label, used, limit, unlimited = false, helper, icon: Icon }) {
  const hasUsage = Number.isFinite(used) && used >= 0;
  const isUnlimited = unlimited || limit === null;
  const hasLimit = !isUnlimited && Number.isFinite(limit) && limit > 0;
  const percent = hasUsage && hasLimit ? Math.min(100, Math.max(0, Math.round((used / limit) * 100))) : 0;
  const atLimit = hasUsage && hasLimit && used >= limit;
  const nearLimit = !atLimit && percent >= 80;

  const barColor = !hasUsage
    ? 'bg-gray-300'
    : isUnlimited
      ? 'bg-brand-600'
      : !hasLimit
        ? 'bg-gray-300'
        : atLimit
          ? 'bg-red-600'
          : nearLimit
            ? 'bg-amber-500'
            : 'bg-brand-600';

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-gray-700">
          {Icon ? <Icon className="h-4 w-4 text-gray-400" aria-hidden="true" /> : null}
          {label}
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-sm tabular-nums text-gray-600">
            <span className="font-semibold text-gray-900">{hasUsage ? used : '—'}</span>
            <span className="text-gray-400"> / </span>
            {isUnlimited ? 'Unlimited' : Number.isFinite(limit) ? limit : '—'}
          </span>
          {!hasUsage ? (
            <StatusBadge tone="slate" label="Unavailable" />
          ) : atLimit ? (
            <StatusBadge tone="red" label="Limit reached" />
          ) : null}
        </div>
      </div>
      <div
        className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-gray-100"
        role={hasUsage && hasLimit ? 'progressbar' : undefined}
        aria-label={label}
        aria-valuemin={hasUsage && hasLimit ? 0 : undefined}
        aria-valuemax={hasUsage && hasLimit ? limit : undefined}
        aria-valuenow={hasUsage && hasLimit ? Math.min(used, limit) : undefined}
      >
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: isUnlimited && hasUsage ? '100%' : `${percent}%` }}
        />
      </div>
      {helper ? <p className="mt-2 text-xs text-gray-500">{helper}</p> : null}
    </div>
  );
}
