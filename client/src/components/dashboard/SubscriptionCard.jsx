import { Link } from 'react-router-dom';
import { ArrowRight, CreditCard } from 'lucide-react';
import { Card, CardHeader, CardContent } from '../ui/Card';
import StatusBadge from '../common/StatusBadge';
import { toneForSubscriptionStatus } from '../../utils/statusTone';
import UsageBar from '../ui/UsageBar';
import { formatDateShort, formatDateShortUTC } from '../../utils/format';

function formatPlanName(planId, plans) {
  const match = plans.find((p) => p.id === planId);
  if (match?.name) return match.name;
  if (!planId) return 'Unknown';
  return String(planId).charAt(0).toUpperCase() + String(planId).slice(1);
}

export default function SubscriptionCard({ subscription, plans, websiteCount, isLoading }) {
  const planName = formatPlanName(subscription?.effectivePlan || subscription?.plan, plans);
  const statusLabel = subscription?.isActive
    ? 'Active'
    : subscription?.status
      ? String(subscription.status).charAt(0).toUpperCase() + String(subscription.status).slice(1)
      : 'Unknown';
  const statusTone = toneForSubscriptionStatus(subscription?.status, subscription?.isActive);
  const maxWebsites = subscription?.limits?.maxWebsites;
  const monthlyAuditLimit = subscription?.usage?.monthlyAuditLimit ?? subscription?.limits?.monthlyAudits;
  const auditsUsed = subscription?.usage?.auditsUsed;

  return (
    <Card className="h-full">
      <CardHeader
        title="Subscription"
        description="Plan and current usage."
        action={
          <Link
            to="/subscription"
            className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 transition-colors hover:text-brand-800"
          >
            Details
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        }
      />

      {isLoading ? (
        <CardContent className="text-sm text-gray-500">Loading subscription...</CardContent>
      ) : !subscription ? (
        <CardContent>
          <div className="flex items-start gap-3 text-sm text-gray-500">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-gray-50 text-gray-400 ring-1 ring-inset ring-gray-200">
              <CreditCard className="h-4 w-4" aria-hidden="true" />
            </div>
            <p>Subscription information is unavailable.</p>
          </div>
        </CardContent>
      ) : (
        <CardContent className="space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Plan</p>
              <p className="mt-1 text-lg font-semibold text-gray-900">{planName}</p>
            </div>
            <StatusBadge value={subscription.status} tone={statusTone} label={statusLabel} />
          </div>

          <dl className="grid grid-cols-2 gap-3 border-t border-gray-100 pt-4 text-sm">
            <div>
              <dt className="text-xs text-gray-500">Billing cycle</dt>
              <dd className="mt-0.5 font-medium capitalize text-gray-900">{subscription.billingCycle || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-gray-500">Period end</dt>
              <dd className="mt-0.5 font-medium text-gray-900">
                {subscription.endDate ? formatDateShort(subscription.endDate) : 'No end date'}
              </dd>
            </div>
          </dl>

          <div className="space-y-4 border-t border-gray-100 pt-4">
            <UsageBar
              label="Websites"
              used={websiteCount}
              limit={maxWebsites}
              unlimited={maxWebsites === null}
              helper={
                maxWebsites === null
                  ? 'Unlimited websites on this plan.'
                  : typeof maxWebsites === 'number'
                    ? `Up to ${maxWebsites} website${maxWebsites === 1 ? '' : 's'} on this plan.`
                    : undefined
              }
            />
            <UsageBar
              label="Monthly audits"
              used={auditsUsed}
              limit={monthlyAuditLimit}
              helper={
                subscription?.usage?.periodEnd
                  ? `Resets ${formatDateShortUTC(subscription.usage.periodEnd)} (UTC).`
                  : undefined
              }
            />
          </div>
        </CardContent>
      )}
    </Card>
  );
}
