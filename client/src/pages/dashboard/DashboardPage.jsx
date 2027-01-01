import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Activity, ShieldCheck, AlertTriangle, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import ErrorState from '../../components/common/ErrorState';
import StatCard from '../../components/dashboard/StatCard';
import RecentWebsitesCard from '../../components/dashboard/RecentWebsitesCard';
import SubscriptionCard from '../../components/dashboard/SubscriptionCard';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { useAuth } from '../../context/useAuth';
import { websiteService } from '../../services/websiteService';
import { subscriptionService } from '../../services/subscriptionService';
import { getApiErrorMessage } from '../../utils/format';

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

function computeWebsiteStats(websites) {
  const scored = websites.filter((w) => Number.isFinite(w.latestScore));
  const avgScore =
    scored.length > 0
      ? Math.round(scored.reduce((sum, w) => sum + w.latestScore, 0) / scored.length)
      : null;

  return {
    total: websites.length,
    active: websites.filter((w) => w.status === 'active').length,
    inactive: websites.filter((w) => w.status === 'inactive').length,
    pausedByPlan: websites.filter((w) => w.isPausedByPlan).length,
    scheduledActive: websites.filter((w) => w.status === 'active' && !w.isPausedByPlan).length,
    verified: websites.filter((w) => w.verificationStatus === 'verified').length,
    pending: websites.filter((w) => w.verificationStatus === 'pending').length,
    failed: websites.filter((w) => w.verificationStatus === 'failed').length,
    scoredCount: scored.length,
    avgScore,
  };
}

export default function DashboardPage() {
  const { user } = useAuth();

  // null means the websites list has never loaded successfully (do not show fake zeros).
  const [websites, setWebsites] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [plans, setPlans] = useState([]);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [partialErrors, setPartialErrors] = useState([]);

  const loadRequestRef = useRef(0);
  const didInitialLoadRef = useRef(false);

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++loadRequestRef.current;
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);
    setPartialErrors([]);

    const [websitesResult, subscriptionResult, plansResult] = await Promise.allSettled([
      websiteService.list(),
      subscriptionService.getCurrent(),
      subscriptionService.getPlans(),
    ]);

    if (requestId !== loadRequestRef.current) return;

    const nextErrors = [];

    if (websitesResult.status === 'fulfilled') {
      setWebsites(normalizeWebsites(websitesResult.value));
    } else {
      nextErrors.push(getApiErrorMessage(websitesResult.reason, 'Unable to load websites.'));
    }

    if (subscriptionResult.status === 'fulfilled') {
      setSubscription(normalizeSubscription(subscriptionResult.value));
    } else {
      nextErrors.push(getApiErrorMessage(subscriptionResult.reason, 'Unable to load subscription.'));
    }

    if (plansResult.status === 'fulfilled') {
      setPlans(normalizePlans(plansResult.value));
    } else {
      nextErrors.push(getApiErrorMessage(plansResult.reason, 'Unable to load plans.'));
    }

    const fatal = websitesResult.status === 'rejected' && subscriptionResult.status === 'rejected';
    if (fatal && !silent) {
      setError('Unable to load dashboard data. Please try again.');
    } else if (nextErrors.length > 0) {
      // Keep any previously loaded data visible; surface partial failures inline and via toast.
      setPartialErrors(nextErrors);
      toast.error(nextErrors[0]);
    }

    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  useEffect(() => {
    if (didInitialLoadRef.current) return;
    didInitialLoadRef.current = true;
    loadDashboard();
  }, [loadDashboard]);

  const hasWebsitesData = websites !== null;
  const stats = useMemo(() => computeWebsiteStats(websites || []), [websites]);
  const recentWebsites = useMemo(() => (websites ? websites.slice(0, 5) : null), [websites]);

  const hasWebsites = hasWebsitesData && websites.length > 0;
  const statUnavailable = isLoading || !hasWebsitesData;

  const statCards = [
    {
      label: 'Total websites',
      value: statUnavailable ? '—' : stats.total,
      note: !hasWebsitesData
        ? 'Website data unavailable.'
        : hasWebsites
          ? `${stats.active} active, ${stats.inactive} inactive`
          : 'No websites added yet.',
      icon: Globe,
    },
    {
      label: 'Scheduled active',
      value: statUnavailable ? '—' : stats.scheduledActive,
      note: !hasWebsitesData
        ? 'Website data unavailable.'
        : stats.pausedByPlan > 0
          ? `${stats.pausedByPlan} paused by plan limit`
          : hasWebsites
            ? 'Active for scheduled audits.'
            : 'No scheduled websites.',
      icon: Activity,
    },
    {
      label: 'Average audit score',
      value: statUnavailable ? '—' : stats.avgScore !== null ? `${stats.avgScore}/100` : '—',
      note: !hasWebsitesData
        ? 'Audit data unavailable.'
        : stats.scoredCount > 0
          ? `Across ${stats.scoredCount} audited website${stats.scoredCount === 1 ? '' : 's'}.`
          : 'Run an audit to see scores.',
      icon: ShieldCheck,
    },
    {
      label: 'Needs attention',
      value: statUnavailable ? '—' : stats.failed + stats.inactive + stats.pausedByPlan,
      note: !hasWebsitesData
        ? 'Website data unavailable.'
        : hasWebsites
          ? `${stats.failed} failed, ${stats.inactive} inactive${stats.pausedByPlan ? `, ${stats.pausedByPlan} paused` : ''}`
          : 'Nothing to review.',
      icon: AlertTriangle,
    },
  ];

  const planLimit = subscription?.limits?.maxWebsites;
  const usageNote = hasWebsitesData
    ? typeof planLimit === 'number'
      ? `Using ${stats.total} of ${planLimit} website slot${planLimit === 1 ? '' : 's'} on your current plan.`
      : planLimit === null
        ? `Using ${stats.total} websites (Unlimited on your current plan).`
        : null
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description={
          user?.name
            ? `Overview for ${user.name.split(' ')[0]}'s workspace.`
            : 'Overview of your websites and subscription.'
        }
        action={
          <Button
            variant="secondary"
            onClick={() => loadDashboard({ silent: !isLoading })}
            disabled={isLoading || isRefreshing}
            loading={isRefreshing}
            icon={RefreshCw}
          >
            Refresh
          </Button>
        }
      />

      {error ? (
        <ErrorState
          title="Could not load dashboard"
          message={error}
          onRetry={() => loadDashboard()}
          retryLabel="Reload dashboard"
        />
      ) : (
        <>
          {!isLoading && partialErrors.length > 0 ? (
            <Alert
              tone="warning"
              title="Some data could not be loaded"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => loadDashboard({ silent: true })}
                  disabled={isRefreshing}
                  loading={isRefreshing}
                  icon={RefreshCw}
                >
                  Retry
                </Button>
              }
            >
              {hasWebsitesData || subscription ? 'Showing the latest available data.' : 'Some sections may be unavailable.'}
            </Alert>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {statCards.map((card) => (
              <StatCard
                key={card.label}
                label={card.label}
                value={card.value}
                note={card.note}
                icon={card.icon}
              />
            ))}
          </div>

          {usageNote ? (
            <div className="rounded-md border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
              <span className="font-medium text-gray-900">Plan usage:</span> {usageNote}
              {stats.total > 0 ? (
                <span className="text-gray-500"> Counts are based on your current website list.</span>
              ) : null}
            </div>
          ) : null}

          <div className="grid gap-6 xl:grid-cols-3">
            <div className="min-w-0 xl:col-span-2">
              <RecentWebsitesCard websites={recentWebsites} isLoading={isLoading} />
            </div>
            <div className="min-w-0 xl:col-span-1">
              <SubscriptionCard
                subscription={subscription}
                plans={plans}
                websiteCount={hasWebsitesData ? stats.total : null}
                isLoading={isLoading}
              />
            </div>
          </div>

          <div className="rounded-lg border border-gray-200 bg-white">
            <div className="border-b border-gray-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-gray-900">Website status</h2>
              <p className="mt-0.5 text-xs text-gray-500">Based on your current website records.</p>
            </div>
            <div className="grid gap-px bg-gray-200 sm:grid-cols-3">
              <div className="bg-white p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Status</p>
                <dl className="mt-3 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-gray-600">Active</dt>
                    <dd className="font-medium tabular-nums text-gray-900">{hasWebsitesData ? stats.active : '—'}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-gray-600">Inactive</dt>
                    <dd className="font-medium tabular-nums text-gray-900">{hasWebsitesData ? stats.inactive : '—'}</dd>
                  </div>
                </dl>
              </div>
              <div className="bg-white p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Verification</p>
                <dl className="mt-3 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-gray-600">Verified</dt>
                    <dd className="font-medium tabular-nums text-gray-900">{hasWebsitesData ? stats.verified : '—'}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-gray-600">Pending</dt>
                    <dd className="font-medium tabular-nums text-gray-900">{hasWebsitesData ? stats.pending : '—'}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="text-gray-600">Failed</dt>
                    <dd className="font-medium tabular-nums text-gray-900">{hasWebsitesData ? stats.failed : '—'}</dd>
                  </div>
                </dl>
              </div>
              <div className="bg-white p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Next steps</p>
                <ul className="mt-3 space-y-2 text-sm text-gray-600">
                  <li className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-gray-400" aria-hidden="true" />
                    <span>
                      {hasWebsites
                        ? 'Review any websites with failed verification.'
                        : hasWebsitesData
                          ? 'Add your first website.'
                          : 'Refresh to load website data.'}
                    </span>
                  </li>
                  <li className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-gray-400" aria-hidden="true" />
                    <span>Open any website to run a manual audit and inspect its JSON report.</span>
                  </li>
                  <li className="flex gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-gray-400" aria-hidden="true" />
                    <span>Check your plan limits on the Subscription page.</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
