import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Globe, BarChart3, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import StatusBadge from '../../components/common/StatusBadge';
import { toneForSubscriptionStatus } from '../../utils/statusTone';
import Button from '../../components/ui/Button';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import UsageBar from '../../components/ui/UsageBar';
import { websiteService } from '../../services/websiteService';
import { subscriptionService } from '../../services/subscriptionService';
import { formatDate, formatDateShort, formatDateShortUTC, getApiErrorMessage } from '../../utils/format';

function normalizeWebsites(response) {
  const list = response?.data?.websites;
  return Array.isArray(list) ? list : [];
}
function normalizeSubscription(response) {
  return response?.data?.subscription || null;
}
function normalizePlans(response) {
  const plans = response?.data?.plans;
  return Array.isArray(plans) ? plans : [];
}
function formatPlanName(planId, plans) {
  const match = plans.find((p) => p.id === planId);
  if (match?.name) return match.name;
  if (!planId) return 'Unknown';
  return String(planId).charAt(0).toUpperCase() + String(planId).slice(1);
}

function DetailRow({ label, value }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <dt className="text-sm text-gray-500">{label}</dt>
      <dd className="text-right text-sm font-medium text-gray-900">{value ?? '—'}</dd>
    </div>
  );
}

function DetailBlock({ label, value }) {
  return (
    <div className="rounded-md border border-gray-200 bg-gray-50 px-4 py-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</dt>
      <dd className="mt-1 text-sm font-semibold text-gray-900">{value ?? '—'}</dd>
    </div>
  );
}

export default function SubscriptionPage() {
  const [subscription, setSubscription] = useState(null);
  const [plans, setPlans] = useState([]);
  const [websiteCount, setWebsiteCount] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const loadRequestRef = useRef(0);
  const didInitialLoadRef = useRef(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++loadRequestRef.current;
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);

    const [subResult, plansResult, websitesResult] = await Promise.allSettled([
      subscriptionService.getCurrent(),
      subscriptionService.getPlans(),
      websiteService.list(),
    ]);

    if (requestId !== loadRequestRef.current) return;

    const nextErrors = [];

    if (subResult.status === 'fulfilled') {
      setSubscription(normalizeSubscription(subResult.value));
    } else {
      nextErrors.push(getApiErrorMessage(subResult.reason, 'Unable to load subscription.'));
      if (!silent) setError(nextErrors[0]);
    }

    if (plansResult.status === 'fulfilled') {
      setPlans(normalizePlans(plansResult.value));
    } else {
      nextErrors.push(getApiErrorMessage(plansResult.reason, 'Unable to load available plans.'));
    }

    if (websitesResult.status === 'fulfilled') {
      setWebsiteCount(normalizeWebsites(websitesResult.value).length);
    } else {
      setWebsiteCount(null);
      nextErrors.push(getApiErrorMessage(websitesResult.reason, 'Unable to load website usage.'));
    }

    // Avoid contradictory success + error toasts: only celebrate a fully clean refresh.
    if (nextErrors.length > 0) {
      if (silent || subResult.status === 'fulfilled') toast.error(nextErrors[0]);
    } else if (silent) {
      toast.success('Subscription refreshed.');
    }

    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  useEffect(() => {
    if (didInitialLoadRef.current) return;
    didInitialLoadRef.current = true;
    load();
  }, [load]);

  const currentPlanId = subscription?.effectivePlan || subscription?.plan;
  const currentPlanName = formatPlanName(currentPlanId, plans);
  const statusLabel = subscription?.isActive
    ? 'Active'
    : subscription?.status
      ? String(subscription.status).charAt(0).toUpperCase() + String(subscription.status).slice(1)
      : 'Unknown';

  const limits = subscription?.limits || {};
  const usage = subscription?.usage || {};

  return (
    <div className="space-y-6">
      <PageHeader
        title="Subscription"
        description="Your current plan, limits, and usage."
        action={
          <Button
            variant="secondary"
            onClick={() => load({ silent: true })}
            disabled={isLoading || isRefreshing}
            loading={isRefreshing}
            icon={RefreshCw}
          >
            Refresh
          </Button>
        }
      />

      {error ? (
        <ErrorState title="Could not load subscription" message={error} onRetry={() => load()} retryLabel="Reload" />
      ) : isLoading ? (
        <Card className="px-6 py-14">
          <div className="flex justify-center">
            <LoadingSpinner label="Loading subscription..." />
          </div>
        </Card>
      ) : (
        <>
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-1">
              <CardHeader title="Current plan" description="Subscription details from your account." />
              <CardContent>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xl font-semibold text-gray-900">{currentPlanName}</p>
                    <p className="mt-0.5 text-xs capitalize text-gray-500">{currentPlanId || '—'} plan</p>
                  </div>
                  <StatusBadge
                    value={subscription?.status}
                    tone={toneForSubscriptionStatus(subscription?.status, subscription?.isActive)}
                    label={statusLabel}
                  />
                </div>

                <dl className="mt-5 divide-y divide-gray-100 border-t border-gray-100">
                  <DetailRow
                    label="Billing cycle"
                    value={
                      subscription?.billingCycle
                        ? String(subscription.billingCycle).charAt(0).toUpperCase() +
                          String(subscription.billingCycle).slice(1)
                        : '—'
                    }
                  />
                  <DetailRow label="Start date" value={formatDateShort(subscription?.startDate)} />
                  <DetailRow
                    label="End date"
                    value={subscription?.endDate ? formatDateShort(subscription.endDate) : 'No end date'}
                  />
                  <DetailRow label="Status" value={statusLabel} />
                </dl>

                {subscription?.isExpired ? (
                  <p className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    This subscription has expired. Effective limits fall back to the Free plan.
                  </p>
                ) : null}
              </CardContent>
            </Card>

            <div className="space-y-4 lg:col-span-2">
              <div className="grid gap-4 sm:grid-cols-2">
                <Card>
                  <CardContent>
                    <UsageBar
                      label="Websites"
                      used={websiteCount}
                      limit={limits.maxWebsites}
                      icon={Globe}
                      helper={
                        typeof limits.maxWebsites === 'number'
                          ? `Website slots used on the ${currentPlanName} plan.`
                          : undefined
                      }
                    />
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <UsageBar
                      label="Monthly audits"
                      used={usage.auditsUsed}
                      limit={usage.monthlyAuditLimit ?? limits.monthlyAudits}
                      icon={BarChart3}
                      helper={
                        usage.periodEnd
                          ? `Resets ${formatDateShortUTC(usage.periodEnd)} (UTC).`
                          : 'Monthly audit usage for the current period.'
                      }
                    />
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader title="Usage details" description="Limits and current usage for this billing period." />
                <CardContent>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <DetailBlock label="Website limit" value={limits.maxWebsites ?? '—'} />
                    <DetailBlock label="Websites used" value={websiteCount ?? '—'} />
                    <DetailBlock
                      label="Monthly audit limit"
                      value={usage.monthlyAuditLimit ?? limits.monthlyAudits ?? '—'}
                    />
                    <DetailBlock label="Audits used" value={usage.auditsUsed ?? '—'} />
                    <DetailBlock label="Audits remaining" value={usage.remainingAudits ?? '—'} />
                    <DetailBlock
                      label="Audit period"
                      value={`${usage.periodStart ? formatDateShortUTC(usage.periodStart) : '—'} – ${
                        usage.periodEnd ? formatDateShortUTC(usage.periodEnd) : '—'
                      }`}
                    />
                  </dl>
                  <p className="mt-4 text-xs text-gray-500">
                    Current audit period: {formatDate(usage.periodStart)} to {formatDate(usage.periodEnd)}.
                  </p>
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader
              title="Available plans"
              description="Plans and limits from the FlowPilot API. Plan changes are not available in this interface."
            />
            <CardContent>
              {plans.length === 0 ? (
                <p className="text-sm text-gray-500">No plans available.</p>
              ) : (
                <div className="grid gap-4 md:grid-cols-3">
                  {plans.map((plan) => {
                    const isCurrent = plan.id === currentPlanId;
                    return (
                      <div
                        key={plan.id}
                        className={`relative rounded-md border p-5 ${
                          isCurrent ? 'border-brand-600 bg-brand-50/40' : 'border-gray-200 bg-white'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h3 className="text-base font-semibold text-gray-900">{plan.name}</h3>
                            <p className="mt-0.5 text-xs capitalize text-gray-500">{plan.id} plan</p>
                          </div>
                          {isCurrent ? <StatusBadge tone="green" label="Current" /> : null}
                        </div>

                        <ul className="mt-5 space-y-2.5 text-sm text-gray-700">
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                            <span>
                              <span className="font-medium text-gray-900">{plan.maxWebsites}</span>{' '}
                              website{plan.maxWebsites === 1 ? '' : 's'}
                            </span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                            <span>
                              <span className="font-medium text-gray-900">{plan.monthlyAudits}</span> audits per month
                            </span>
                          </li>
                        </ul>

                        {isCurrent ? (
                          <p className="mt-5 border-t border-brand-100 pt-4 text-xs font-medium text-brand-800">
                            This is your current plan.
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
