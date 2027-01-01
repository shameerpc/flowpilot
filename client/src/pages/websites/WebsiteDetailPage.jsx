import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ExternalLink,
  Play,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Sparkles,
  Lock,
  Globe,
  Clock,
} from 'lucide-react';
import toast from 'react-hot-toast';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import StatusBadge from '../../components/common/StatusBadge';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';
import EmptyState from '../../components/ui/EmptyState';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import { websiteService } from '../../services/websiteService';
import { subscriptionService } from '../../services/subscriptionService';
import {
  enqueueWebsiteAudit,
  getWebsiteAuditHistory,
  getWebsiteAuditDetail,
} from '../../services/auditService';
import { toneForVerificationStatus, toneForWebsiteStatus } from '../../utils/statusTone';
import { formatDate, formatDateShort, getApiErrorMessage } from '../../utils/format';

const SCHEDULE_OPTIONS = [
  { value: 'daily', label: 'Daily', minutes: 1440 },
  { value: 'hourly', label: 'Hourly (Pro+)', minutes: 60 },
  { value: 'every_15m', label: 'Every 15 min (Business)', minutes: 15 },
];

const PLAN_MIN_MINUTES = {
  free: 1440,
  pro: 60,
  business: 15,
};

const CATEGORY_LABELS = {
  seo: 'SEO',
  performance: 'Performance',
  security: 'Security',
  accessibility: 'Accessibility',
  content: 'Content',
};

function toneForRunStatus(status) {
  if (status === 'completed') return 'green';
  if (status === 'queued' || status === 'running') return 'amber';
  if (status === 'failed') return 'red';
  return 'slate';
}

function toneForSeverity(severity) {
  if (severity === 'critical') return 'red';
  if (severity === 'warning') return 'amber';
  return 'slate';
}

function scoreColorClass(score) {
  if (!Number.isFinite(score)) return 'bg-gray-200';
  if (score >= 85) return 'bg-brand-600';
  if (score >= 60) return 'bg-amber-500';
  return 'bg-red-600';
}

function scoreTextClass(score) {
  if (!Number.isFinite(score)) return 'text-gray-400';
  if (score >= 85) return 'text-brand-700';
  if (score >= 60) return 'text-amber-700';
  return 'text-red-700';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function CheckRow({ label, value, ok }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 text-sm">
      <dt className="flex items-center gap-2 text-gray-600">
        {ok === true ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
        ) : ok === false ? (
          <XCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
        ) : (
          <Clock className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
        )}
        <span>{label}</span>
      </dt>
      <dd className="text-right font-medium text-gray-900">{value}</dd>
    </div>
  );
}

export default function WebsiteDetailPage() {
  const { id } = useParams();

  const [website, setWebsite] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [runs, setRuns] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [selectedRunDetail, setSelectedRunDetail] = useState(null);
  const [detailError, setDetailError] = useState(null);

  const [severityFilter, setSeverityFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const [isEnqueueing, setIsEnqueueing] = useState(false);
  const [isTogglingStatus, setIsTogglingStatus] = useState(false);
  const [isUpdatingSchedule, setIsUpdatingSchedule] = useState(false);
  const [actionError, setActionError] = useState(null);

  const [reloadKey, setReloadKey] = useState(0);
  const [loadedKey, setLoadedKey] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [detailLoadedKey, setDetailLoadedKey] = useState(null);

  const activeKey = id ? `${id}:${reloadKey}` : null;
  const isLoading = Boolean(activeKey && loadedKey !== activeKey);

  useEffect(() => {
    if (!id || !activeKey) return undefined;
    let active = true;

    const loadAll = async () => {
      try {
        const [siteRes, subRes, historyRes] = await Promise.allSettled([
          websiteService.getById(id),
          subscriptionService.getCurrent(),
          getWebsiteAuditHistory(id, { page: 1, limit: 20 }),
        ]);

        if (!active) return;

        if (siteRes.status === 'rejected') {
          setLoadError(getApiErrorMessage(siteRes.reason, 'Unable to load website details.'));
          setWebsite(null);
          return;
        }

        const nextSite = siteRes.value?.data?.website || null;
        setWebsite(nextSite);
        setLoadError(null);

        if (subRes.status === 'fulfilled') {
          setSubscription(subRes.value?.data?.subscription || null);
        }

        if (historyRes.status === 'fulfilled') {
          const list = Array.isArray(historyRes.value?.data?.runs) ? historyRes.value.data.runs : [];
          setRuns(list);
          setSelectedRunId((prev) => {
            if (prev && list.some((r) => r.id === prev)) return prev;
            const latestCompleted = list.find((r) => r.status === 'completed');
            return latestCompleted?.id || list[0]?.id || null;
          });
        }
      } catch (err) {
        if (!active) return;
        setLoadError(getApiErrorMessage(err, 'Unable to load website details.'));
      } finally {
        if (active) setLoadedKey(activeKey);
      }
    };

    loadAll();
    return () => {
      active = false;
    };
  }, [id, activeKey]);

  const hasActiveRun = useMemo(
    () => runs.some((r) => r.status === 'queued' || r.status === 'running'),
    [runs]
  );

  // Auto-poll run history while a run is queued or running.
  useEffect(() => {
    if (!id || !hasActiveRun) return undefined;
    const timer = setInterval(async () => {
      try {
        const historyRes = await getWebsiteAuditHistory(id, { page: 1, limit: 20 });
        const list = Array.isArray(historyRes?.data?.runs) ? historyRes.data.runs : [];
        setRuns(list);
        const latestCompleted = list.find((r) => r.status === 'completed');
        if (latestCompleted) {
          setSelectedRunId((prev) => prev || latestCompleted.id);
        }
      } catch {
        // Silent background poll failure.
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [id, hasActiveRun]);

  const detailKey = id && selectedRunId ? `${id}:${selectedRunId}:${runs.find((r) => r.id === selectedRunId)?.status || ''}` : null;
  const isLoadingDetail = Boolean(detailKey && detailLoadedKey !== detailKey);

  useEffect(() => {
    if (!id || !selectedRunId || !detailKey) return undefined;
    let active = true;

    const loadDetail = async () => {
      try {
        const res = await getWebsiteAuditDetail(id, selectedRunId);
        if (!active) return;
        setSelectedRunDetail(res?.data?.run || null);
        setDetailError(null);
      } catch (err) {
        if (!active) return;
        setDetailError(getApiErrorMessage(err, 'Unable to load audit report.'));
      } finally {
        if (active) setDetailLoadedKey(detailKey);
      }
    };

    loadDetail();
    return () => {
      active = false;
    };
  }, [id, selectedRunId, detailKey]);

  const effectivePlan = subscription?.effectivePlan || subscription?.plan || 'free';
  const minAllowedMinutes = PLAN_MIN_MINUTES[effectivePlan] ?? 1440;
  const aiAllowedOnPlan = subscription?.limits?.aiSuggestions ?? effectivePlan !== 'free';

  const handleEnqueueAudit = async () => {
    if (!website?.id || isEnqueueing) return;
    setIsEnqueueing(true);
    setActionError(null);
    try {
      const res = await enqueueWebsiteAudit(website.id);
      const run = res?.data?.run;
      if (run?.id) {
        setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
        setSelectedRunId(run.id);
      }
      toast.success(res?.data?.duplicate ? 'An audit is already queued.' : 'Audit queued for background execution.');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Unable to queue audit.');
      setActionError(msg);
      toast.error(msg);
    } finally {
      setIsEnqueueing(false);
    }
  };

  // Optimistic active/inactive toggle with rollback on failure.
  const handleToggleStatus = async () => {
    if (!website?.id || isTogglingStatus || website.isPausedByPlan) return;
    const prevStatus = website.status;
    const nextStatus = prevStatus === 'active' ? 'inactive' : 'active';
    setIsTogglingStatus(true);
    setActionError(null);
    setWebsite((prev) => (prev ? { ...prev, status: nextStatus } : prev));
    try {
      const res = await websiteService.update(website.id, { status: nextStatus });
      if (res?.data?.website) setWebsite(res.data.website);
      toast.success(`Website marked ${nextStatus}.`);
    } catch (err) {
      setWebsite((prev) => (prev ? { ...prev, status: prevStatus } : prev));
      const msg = getApiErrorMessage(err, 'Unable to update website status.');
      setActionError(msg);
      toast.error(msg);
    } finally {
      setIsTogglingStatus(false);
    }
  };

  const handleScheduleChange = async (event) => {
    const nextSchedule = event.target.value;
    if (!website?.id || isUpdatingSchedule || nextSchedule === website.schedule) return;
    const prevSchedule = website.schedule;
    setIsUpdatingSchedule(true);
    setActionError(null);
    setWebsite((prev) => (prev ? { ...prev, schedule: nextSchedule } : prev));
    try {
      const res = await websiteService.update(website.id, { schedule: nextSchedule });
      if (res?.data?.website) setWebsite(res.data.website);
      toast.success(`Schedule updated to ${nextSchedule.replace('_', ' ')}.`);
    } catch (err) {
      setWebsite((prev) => (prev ? { ...prev, schedule: prevSchedule } : prev));
      const msg = getApiErrorMessage(err, 'Unable to update audit schedule.');
      setActionError(msg);
      toast.error(msg);
    } finally {
      setIsUpdatingSchedule(false);
    }
  };

  const filteredIssues = useMemo(() => {
    const items = selectedRunDetail?.issues || [];
    return items.filter((issue) => {
      if (severityFilter !== 'all' && issue.severity !== severityFilter) return false;
      if (categoryFilter !== 'all' && issue.category !== categoryFilter) return false;
      return true;
    });
  }, [selectedRunDetail, severityFilter, categoryFilter]);

  if (isLoading) {
    return (
      <Card className="px-6 py-16">
        <div className="flex justify-center">
          <LoadingSpinner label="Loading website details..." />
        </div>
      </Card>
    );
  }

  if (loadError || !website) {
    return (
      <div className="space-y-4">
        <Link to="/websites" className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-900">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to websites
        </Link>
        <ErrorState
          title="Could not load website"
          message={loadError || 'Website not found.'}
          onRetry={() => setReloadKey((k) => k + 1)}
          retryLabel="Retry"
        />
      </div>
    );
  }

  const checks = selectedRunDetail?.checks || null;
  const aiPayload = selectedRunDetail?.aiSuggestions || null;
  const aiStatus = selectedRunDetail?.aiStatus || (aiAllowedOnPlan ? 'pending' : 'skipped_plan');

  return (
    <div className="space-y-6">
      <div>
        <Link to="/websites" className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-900">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to websites
        </Link>
      </div>

      {/* Header */}
      <Card className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-xl font-semibold tracking-tight text-gray-900">{website.name}</h1>
              <StatusBadge value={website.status} tone={toneForWebsiteStatus(website.status)} />
              <StatusBadge value={website.verificationStatus} tone={toneForVerificationStatus(website.verificationStatus)} />
              {website.isPausedByPlan ? (
                <StatusBadge tone="amber" label="Paused by plan" />
              ) : null}
            </div>
            <a
              href={website.url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex max-w-full items-center gap-1.5 break-all text-sm text-brand-700 hover:text-brand-800"
            >
              <span>{website.url}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
            <p className="text-xs text-gray-500">
              Last audit: {website.lastAuditAt ? formatDate(website.lastAuditAt) : 'Not audited yet'}
              {website.nextAuditAt && !website.isPausedByPlan && website.status === 'active'
                ? ` · Next scheduled: ${formatDateShort(website.nextAuditAt)}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={website.schedule || 'daily'}
              onChange={handleScheduleChange}
              disabled={isUpdatingSchedule || website.isPausedByPlan}
              aria-label="Audit schedule"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15 disabled:opacity-60"
            >
              {SCHEDULE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} disabled={opt.minutes < minAllowedMinutes}>
                  {opt.label}
                </option>
              ))}
            </select>

            <Button
              variant="secondary"
              onClick={handleToggleStatus}
              disabled={isTogglingStatus || website.isPausedByPlan}
              loading={isTogglingStatus}
            >
              {website.status === 'active' ? 'Pause' : 'Activate'}
            </Button>

            <Button
              variant="secondary"
              icon={RefreshCw}
              onClick={() => setReloadKey((k) => k + 1)}
            >
              Refresh
            </Button>

            <Button
              icon={Play}
              loading={isEnqueueing}
              disabled={isEnqueueing || website.isPausedByPlan}
              onClick={handleEnqueueAudit}
            >
              Run audit
            </Button>
          </div>
        </div>

        {website.isPausedByPlan ? (
          <Alert tone="warning" title="Paused due to plan limit" className="mt-4">
            This website exceeds your current plan&apos;s active website limit and is paused from scheduled audits.{' '}
            <Link to="/subscription" className="font-medium underline">Upgrade your plan</Link> or remove older websites to reactivate it.
          </Alert>
        ) : null}

        {actionError ? <Alert tone="error" className="mt-4">{actionError}</Alert> : null}
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        {/* Run history */}
        <Card className="overflow-hidden xl:col-span-1">
          <CardHeader
            title="Audit run history"
            description={hasActiveRun ? 'Auto-refreshing while audit runs...' : 'Click a run to inspect its report.'}
          />
          {runs.length === 0 ? (
            <EmptyState
              icon={Globe}
              title="No audits yet"
              description="Click Run audit above to queue your first website audit."
            />
          ) : (
            <div className="divide-y divide-gray-100">
              {runs.map((run) => {
                const selected = run.id === selectedRunId;
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => setSelectedRunId(run.id)}
                    className={`w-full px-5 py-3.5 text-left transition-colors ${
                      selected ? 'bg-brand-50/60' : 'bg-white hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge value={run.status} tone={toneForRunStatus(run.status)} />
                      <span className={`text-sm font-semibold tabular-nums ${scoreTextClass(run.overallScore)}`}>
                        {Number.isFinite(run.overallScore) ? `${run.overallScore}/100` : '—'}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-gray-600">{formatDate(run.createdAt)}</p>
                    <p className="mt-0.5 text-[11px] text-gray-500">
                      {run.trigger} · Attempt {run.attempt}/{run.maxAttempts}
                      {Number.isFinite(run.durationMs) ? ` · ${(run.durationMs / 1000).toFixed(1)}s` : ''}
                    </p>
                    {run.errorReason ? (
                      <p className="mt-1 truncate text-xs text-red-700" title={run.errorReason}>
                        {run.errorReason}
                      </p>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {/* Report + AI Suggestions */}
        <div className="space-y-6 xl:col-span-2">
          {!selectedRunId ? (
            <Card>
              <EmptyState
                icon={Play}
                title="No report selected"
                description="Run your first audit to see scores, technical checks, issues, and AI suggestions."
                action={
                  <Button icon={Play} onClick={handleEnqueueAudit} loading={isEnqueueing} disabled={website.isPausedByPlan}>
                    Run first audit
                  </Button>
                }
              />
            </Card>
          ) : isLoadingDetail ? (
            <Card className="px-6 py-14">
              <div className="flex justify-center">
                <LoadingSpinner label="Loading audit report..." />
              </div>
            </Card>
          ) : detailError ? (
            <ErrorState title="Could not load report" message={detailError} onRetry={() => setReloadKey((k) => k + 1)} />
          ) : selectedRunDetail?.status === 'queued' || selectedRunDetail?.status === 'running' ? (
            <Card>
              <CardContent className="flex items-center gap-3 py-10">
                <LoadingSpinner label={`Audit is ${selectedRunDetail.status}. This page updates automatically...`} />
              </CardContent>
            </Card>
          ) : selectedRunDetail?.status === 'failed' ? (
            <Alert tone="error" title="Audit run failed">
              {selectedRunDetail.errorReason || 'The target website could not be audited.'}
            </Alert>
          ) : selectedRunDetail ? (
            <>
              {/* Score overview */}
              <Card>
                <CardHeader
                  title="Structured audit report"
                  description={`Scanned ${selectedRunDetail.pagesScanned} page${selectedRunDetail.pagesScanned === 1 ? '' : 's'} · Completed ${formatDate(selectedRunDetail.completedAt)}`}
                />
                <CardContent className="space-y-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Overall score</p>
                      <p className={`mt-1 text-3xl font-semibold tabular-nums ${scoreTextClass(selectedRunDetail.overallScore)}`}>
                        {selectedRunDetail.overallScore ?? '—'}
                        <span className="ml-1 text-sm font-normal text-gray-400">/ 100</span>
                      </p>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-gray-100 sm:max-w-xs">
                      <div
                        className={`h-full rounded-full transition-all ${scoreColorClass(selectedRunDetail.overallScore)}`}
                        style={{ width: `${selectedRunDetail.overallScore ?? 0}%` }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    {Object.entries(CATEGORY_LABELS).map(([key, label]) => {
                      const val = selectedRunDetail.categoryScores?.[key];
                      return (
                        <div key={key} className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2.5">
                          <p className="text-xs text-gray-500">{label}</p>
                          <p className={`mt-1 text-lg font-semibold tabular-nums ${scoreTextClass(val)}`}>
                            {Number.isFinite(val) ? val : '—'}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>

              {/* Technical checks */}
              {checks ? (
                <Card>
                  <CardHeader title="Technical checks" description="Measured directly during the crawl (no raw HTML stored)." />
                  <CardContent>
                    <dl className="divide-y divide-gray-100">
                      <CheckRow label="HTTPS enabled" value={checks.isHttps ? 'Yes' : 'No'} ok={checks.isHttps} />
                      <CheckRow label="HTTP status code" value={checks.statusCode ?? '—'} ok={checks.statusCode >= 200 && checks.statusCode < 400} />
                      <CheckRow label="Response time" value={Number.isFinite(checks.responseTimeMs) ? `${checks.responseTimeMs} ms` : '—'} ok={checks.responseTimeMs <= 1000} />
                      <CheckRow label="HTML page size" value={formatBytes(checks.pageSizeBytes)} ok={(checks.pageSizeBytes || 0) <= 500 * 1024} />
                      <CheckRow label="Title tag" value={checks.title ? `${checks.titleLength} chars` : 'Missing'} ok={Boolean(checks.title)} />
                      <CheckRow label="Meta description" value={checks.metaDescription ? `${checks.metaDescriptionLength} chars` : 'Missing'} ok={Boolean(checks.metaDescription)} />
                      <CheckRow label="H1 headings" value={String(checks.h1Count ?? 0)} ok={checks.h1Count === 1} />
                      <CheckRow
                        label="Images missing alt"
                        value={`${checks.imagesMissingAlt ?? 0} / ${checks.totalImages ?? 0}`}
                        ok={(checks.imagesMissingAlt ?? 0) === 0}
                      />
                      <CheckRow label="Internal links found" value={String(checks.internalLinksCount ?? 0)} ok={(checks.internalLinksCount ?? 0) > 0} />
                      <CheckRow label="robots.txt" value={checks.robotsTxt?.found ? 'Found' : 'Missing'} ok={Boolean(checks.robotsTxt?.found)} />
                      <CheckRow label="sitemap.xml" value={checks.sitemapXml?.found ? `Found (${checks.sitemapXml.urlCount} URLs)` : 'Missing'} ok={Boolean(checks.sitemapXml?.found)} />
                      <CheckRow
                        label="Structured data (schema.org)"
                        value={checks.structuredData?.found ? checks.structuredData.types.join(', ') : 'None detected'}
                        ok={Boolean(checks.structuredData?.found)}
                      />
                      <CheckRow
                        label="PageSpeed Insights"
                        value={
                          checks.pageSpeed?.available
                            ? `${checks.pageSpeed.performanceScore ?? '—'}/100`
                            : checks.pageSpeed?.skippedReason || 'Skipped'
                        }
                        ok={checks.pageSpeed?.available ? true : undefined}
                      />
                    </dl>
                  </CardContent>
                </Card>
              ) : null}

              {/* Pages scanned */}
              {Array.isArray(checks?.pages) && checks.pages.length > 0 ? (
                <Card className="overflow-hidden">
                  <CardHeader title="Pages scanned" description="Homepage plus up to 5 allowed same-origin internal pages." />
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-xs">
                      <thead className="bg-gray-50">
                        <tr>
                          <th scope="col" className="px-5 py-2.5 text-left font-medium text-gray-500">URL</th>
                          <th scope="col" className="px-5 py-2.5 text-left font-medium text-gray-500">Status</th>
                          <th scope="col" className="px-5 py-2.5 text-left font-medium text-gray-500">Time</th>
                          <th scope="col" className="px-5 py-2.5 text-left font-medium text-gray-500">Size</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {checks.pages.map((p) => (
                          <tr key={p.url}>
                            <td className="max-w-[260px] truncate px-5 py-2.5 text-gray-800" title={p.url}>{p.url}</td>
                            <td className="whitespace-nowrap px-5 py-2.5 text-gray-600">{p.statusCode ?? 'Error'}</td>
                            <td className="whitespace-nowrap px-5 py-2.5 text-gray-600">{Number.isFinite(p.responseTimeMs) ? `${p.responseTimeMs} ms` : '—'}</td>
                            <td className="whitespace-nowrap px-5 py-2.5 text-gray-600">{formatBytes(p.pageSizeBytes)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              ) : null}

              {/* Issues list */}
              <Card>
                <CardHeader
                  title={`Issues (${selectedRunDetail.issues?.length || 0})`}
                  action={
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={severityFilter}
                        onChange={(e) => setSeverityFilter(e.target.value)}
                        aria-label="Filter issues by severity"
                        className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs text-gray-700"
                      >
                        <option value="all">All severities</option>
                        <option value="critical">Critical</option>
                        <option value="warning">Warning</option>
                        <option value="info">Info</option>
                      </select>
                      <select
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value)}
                        aria-label="Filter issues by category"
                        className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs text-gray-700"
                      >
                        <option value="all">All categories</option>
                        {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>{label}</option>
                        ))}
                      </select>
                    </div>
                  }
                />
                <CardContent>
                  {filteredIssues.length === 0 ? (
                    <p className="text-sm text-gray-500">No issues match the current filters.</p>
                  ) : (
                    <div className="space-y-3">
                      {filteredIssues.map((issue, idx) => (
                        <div key={`${issue.code}-${idx}`} className="rounded-md border border-gray-200 p-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge value={issue.severity} tone={toneForSeverity(issue.severity)} />
                            <StatusBadge tone="slate" label={CATEGORY_LABELS[issue.category] || issue.category} />
                          </div>
                          <p className="mt-2 text-sm font-medium text-gray-900">{issue.message}</p>
                          <p className="mt-1 text-xs text-gray-600">{issue.recommendation}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* AI Suggestions */}
              <Card>
                <CardHeader
                  title="AI suggestions"
                  description="Generated from the structured JSON audit report (never raw HTML)."
                />
                <CardContent>
                  {!aiAllowedOnPlan || aiStatus === 'skipped_plan' ? (
                    <div className="flex flex-col items-start gap-3 rounded-md border border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-start gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-white text-gray-500 ring-1 ring-inset ring-gray-200">
                          <Lock className="h-4 w-4" aria-hidden="true" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-gray-900">Available on Pro &amp; Business plans</p>
                          <p className="mt-0.5 text-xs text-gray-600">
                            Free plan includes the full audit report. Upgrade to unlock automated AI recommendations.
                          </p>
                        </div>
                      </div>
                      <Link
                        to="/subscription"
                        className="inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700"
                      >
                        View plans
                      </Link>
                    </div>
                  ) : aiStatus === 'failed' ? (
                    <Alert tone="warning" title="AI suggestions unavailable for this run">
                      {selectedRunDetail.aiError || 'AI provider could not generate suggestions for this audit.'}
                    </Alert>
                  ) : !aiPayload || !Array.isArray(aiPayload.suggestions) || aiPayload.suggestions.length === 0 ? (
                    <p className="text-sm text-gray-500">No AI suggestions recorded for this audit run yet.</p>
                  ) : (
                    <div className="space-y-3">
                      {aiPayload.summary ? (
                        <p className="rounded-md bg-gray-50 px-3.5 py-2.5 text-xs text-gray-700">
                          {aiPayload.summary}
                        </p>
                      ) : null}
                      {aiPayload.suggestions.map((item, idx) => (
                        <article key={`${item.title}-${idx}`} className="rounded-md border border-gray-200 p-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge tone="slate" label={CATEGORY_LABELS[item.category] || item.category} />
                            <StatusBadge
                              tone={item.priority === 'high' ? 'red' : item.priority === 'medium' ? 'amber' : 'slate'}
                              label={`${item.priority} priority`}
                            />
                            <StatusBadge
                              tone={item.basis === 'verified_metadata' ? 'green' : item.basis === 'manual_verification_required' ? 'amber' : 'dark'}
                              label={item.basis === 'verified_metadata' ? 'Verified' : item.basis === 'manual_verification_required' ? 'Manual check' : 'AI suggestion'}
                            />
                          </div>
                          <h3 className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                            <Sparkles className="h-3.5 w-3.5 text-brand-600" aria-hidden="true" />
                            {item.title}
                          </h3>
                          <p className="mt-1 text-xs leading-relaxed text-gray-600">{item.recommendation}</p>
                        </article>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          ) : null}
        </div>
      </div>

      {/* Subtle warning indicator if any run in history has alert */}
      {runs.some((r) => r.status === 'failed') ? (
        <Alert tone="info">
          Failed audit runs do not affect scheduled execution for your other websites. Transient network errors are automatically retried with exponential backoff (up to 3 attempts).
        </Alert>
      ) : null}
    </div>
  );
}
