import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Globe, RefreshCw, Search, Pencil, Trash2, ExternalLink, Sparkles, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import ConfirmDialog from '../../components/common/ConfirmDialog';
import WebsiteFormModal from '../../components/websites/WebsiteFormModal';
import AiSuggestionsModal from '../../components/websites/AiSuggestionsModal';
import StatusBadge from '../../components/common/StatusBadge';
import { toneForVerificationStatus, toneForWebsiteStatus } from '../../utils/statusTone';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';
import EmptyState from '../../components/ui/EmptyState';
import { Card } from '../../components/ui/Card';
import { websiteService } from '../../services/websiteService';
import { subscriptionService } from '../../services/subscriptionService';
import {
  formatDateShort,
  getApiErrorCode,
  getApiErrorDetails,
  getApiFieldErrors,
  getApiErrorMessage,
} from '../../utils/format';

function normalizeWebsitesResponse(response) {
  const websites = response?.data?.websites;
  return Array.isArray(websites) ? websites : [];
}

const SCHEDULE_LABELS = {
  daily: 'Daily',
  hourly: 'Hourly',
  every_15m: '15 min',
};

function mapServerFieldErrors(error) {
  const code = getApiErrorCode(error);
  const details = getApiErrorDetails(error);
  const fieldErrors = getApiFieldErrors(error);

  if (code === 'SCHEDULE_NOT_ALLOWED_ON_PLAN' && !fieldErrors.schedule) {
    return {
      ...fieldErrors,
      schedule: getApiErrorMessage(error, 'This audit schedule is not included in your current plan.'),
    };
  }

  // Map known URL-specific backend codes to the URL field when field-level details are absent.
  if (
    ['INVALID_URL', 'URL_NOT_ALLOWED', 'URL_DNS_UNRESOLVABLE', 'URL_UNREACHABLE', 'WEBSITE_EXISTS'].includes(code) &&
    !fieldErrors.url
  ) {
    const fallback =
      code === 'WEBSITE_EXISTS'
        ? 'This website is already in your account.'
        : code === 'URL_UNREACHABLE'
          ? 'This website could not be reached. Please verify the URL is live.'
          : 'Please enter a valid public website URL.';
    return { ...fieldErrors, url: getApiErrorMessage(error, fallback) };
  }

  // Defensive: also map array details if present.
  if (Array.isArray(details)) {
    for (const item of details) {
      if (item?.field && item?.message && !fieldErrors[item.field]) {
        fieldErrors[item.field] = item.message;
      }
    }
  }

  return fieldErrors;
}

function getFriendlyError(error, fallback) {
  const code = getApiErrorCode(error);
  const details = getApiErrorDetails(error);

  if (code === 'WEBSITE_LIMIT_EXCEEDED') {
    const max = details?.maxWebsites;
    const plan = details?.plan;
    if (Number.isFinite(max) && plan) {
      return `Website limit reached (${max} on the ${plan} plan). Upgrade or remove an existing website to add another.`;
    }
    return getApiErrorMessage(error, 'Your plan website limit has been reached.');
  }

  if (code === 'SCHEDULE_NOT_ALLOWED_ON_PLAN') {
    return getApiErrorMessage(error, 'This audit schedule requires a higher plan.');
  }

  if (code === 'URL_UNREACHABLE' || code === 'URL_DNS_UNRESOLVABLE') {
    return getApiErrorMessage(error, 'This domain is unreachable or could not be resolved.');
  }

  if (code === 'WEBSITE_EXISTS') {
    return getApiErrorMessage(error, 'This website is already in your account.');
  }

  if (code === 'WEBSITE_NOT_FOUND') {
    return 'This website could not be found. It may have been deleted.';
  }

  if (code === 'VALIDATION_ERROR') {
    return getApiErrorMessage(error, 'Please check the form fields and try again.');
  }

  return getApiErrorMessage(error, fallback);
}

function urlsEquivalent(a, b) {
  const clean = (value) => String(value || '').trim().replace(/\/$/, '');
  return clean(a) === clean(b);
}

export default function WebsitesPage() {
  const [websites, setWebsites] = useState([]);
  const [currentPlan, setCurrentPlan] = useState('free');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [toggleError, setToggleError] = useState(null);
  const [togglingIds, setTogglingIds] = useState({});
  const [search, setSearch] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState('create'); // 'create' | 'edit'
  const [activeWebsite, setActiveWebsite] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formServerErrors, setFormServerErrors] = useState({});

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [aiTarget, setAiTarget] = useState(null);

  const loadRequestRef = useRef(0);
  const didInitialLoadRef = useRef(false);
  const editRequestRef = useRef(0);
  const editBaselineRef = useRef(null);

  const loadWebsites = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++loadRequestRef.current;
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setLoadError(null);

    try {
      const [sitesResult, subResult] = await Promise.allSettled([
        websiteService.list(),
        subscriptionService.getCurrent(),
      ]);
      if (requestId !== loadRequestRef.current) return;

      if (subResult.status === 'fulfilled') {
        const sub = subResult.value?.data?.subscription;
        setCurrentPlan(sub?.effectivePlan || sub?.plan || 'free');
      }

      if (sitesResult.status === 'fulfilled') {
        setWebsites(normalizeWebsitesResponse(sitesResult.value));
      } else {
        const message = getFriendlyError(sitesResult.reason, 'Unable to load websites.');
        setLoadError(message);
        if (silent) toast.error(message);
      }
    } finally {
      if (requestId === loadRequestRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (didInitialLoadRef.current) return;
    didInitialLoadRef.current = true;
    loadWebsites();
  }, [loadWebsites]);

  const filteredWebsites = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return websites;
    return websites.filter((site) => {
      const haystack = [site.name, site.url, site.normalizedUrl, site.status, site.verificationStatus]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [websites, search]);

  const openCreate = () => {
    setFormMode('create');
    setActiveWebsite(null);
    setFormServerErrors({});
    setFormOpen(true);
  };

  const openEdit = async (site) => {
    const requestId = ++editRequestRef.current;
    editBaselineRef.current = site;
    setFormMode('edit');
    setActiveWebsite(site);
    setFormServerErrors({});
    setFormOpen(true);

    // Fetch latest details for freshness; fall back to row data on failure.
    try {
      const response = await websiteService.getById(site.id);
      if (requestId !== editRequestRef.current) return;
      const fresh = response?.data?.website;
      if (fresh?.id) setActiveWebsite(fresh);
    } catch (error) {
      if (requestId !== editRequestRef.current) return;
      // Non-blocking: keep row data. If it's truly missing, submit will surface 404.
      const code = getApiErrorCode(error);
      if (code === 'WEBSITE_NOT_FOUND') {
        toast.error('This website could not be found. Refreshing the list.');
        setFormOpen(false);
        setActiveWebsite(null);
        loadWebsites({ silent: true });
      }
    }
  };

  const closeForm = () => {
    if (isSubmitting) return;
    editRequestRef.current += 1;
    editBaselineRef.current = null;
    setFormOpen(false);
    setActiveWebsite(null);
    setFormServerErrors({});
  };

  const handleSubmit = async (payload) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setFormServerErrors({});

    try {
      if (formMode === 'edit' && activeWebsite?.id) {
        const baseline = editBaselineRef.current || activeWebsite;
        // Send only changed fields to avoid unnecessary URL re-validation/reset when unchanged.
        const changes = {};
        if (payload.name !== baseline.name) changes.name = payload.name;
        if (!urlsEquivalent(payload.url, baseline.normalizedUrl || baseline.url)) changes.url = payload.url;
        if (payload.status !== baseline.status) changes.status = payload.status;
        if (payload.schedule && payload.schedule !== (baseline.schedule || 'daily')) {
          changes.schedule = payload.schedule;
        }

        if (Object.keys(changes).length === 0) {
          toast.success('No changes to save.');
          editRequestRef.current += 1;
          editBaselineRef.current = null;
          setFormOpen(false);
          setActiveWebsite(null);
          return;
        }

        const response = await websiteService.update(activeWebsite.id, changes);
        const updated = response?.data?.website;
        // Invalidate any in-flight list load so it cannot overwrite this result.
        loadRequestRef.current += 1;
        setIsLoading(false);
        setIsRefreshing(false);
        if (updated?.id) {
          setWebsites((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        } else {
          await loadWebsites({ silent: true });
        }
        toast.success('Website updated.');
      } else {
        const response = await websiteService.create(payload);
        const created = response?.data?.website;
        loadRequestRef.current += 1;
        setIsLoading(false);
        setIsRefreshing(false);
        if (created?.id) {
          setWebsites((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        } else {
          await loadWebsites({ silent: true });
        }
        toast.success('Website added.');
      }

      editRequestRef.current += 1;
      editBaselineRef.current = null;
      setFormOpen(false);
      setActiveWebsite(null);
    } catch (error) {
      const code = getApiErrorCode(error);
      const fieldErrors = mapServerFieldErrors(error);
      setFormServerErrors(fieldErrors);

      if (code === 'WEBSITE_NOT_FOUND') {
        toast.error(getFriendlyError(error));
        editRequestRef.current += 1;
        editBaselineRef.current = null;
        setFormOpen(false);
        setActiveWebsite(null);
        loadWebsites({ silent: true });
      } else {
        toast.error(getFriendlyError(error, 'Unable to save website.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget?.id || isDeleting) return;
    const targetId = deleteTarget.id;
    setIsDeleting(true);
    try {
      await websiteService.remove(targetId);
      loadRequestRef.current += 1;
      setIsLoading(false);
      setIsRefreshing(false);
      setWebsites((prev) => prev.filter((item) => item.id !== targetId));
      toast.success('Website deleted.');
      setDeleteTarget(null);
    } catch (error) {
      const code = getApiErrorCode(error);
      toast.error(getFriendlyError(error, 'Unable to delete website.'));
      if (code === 'WEBSITE_NOT_FOUND') {
        loadRequestRef.current += 1;
        setIsLoading(false);
        setIsRefreshing(false);
        setWebsites((prev) => prev.filter((item) => item.id !== targetId));
        setDeleteTarget(null);
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handleToggleStatus = async (site) => {
    if (!site?.id || togglingIds[site.id] || site.isPausedByPlan) return;
    const prevStatus = site.status;
    const nextStatus = prevStatus === 'active' ? 'inactive' : 'active';
    setToggleError(null);
    setTogglingIds((prev) => ({ ...prev, [site.id]: true }));

    // Optimistic update.
    setWebsites((prev) =>
      prev.map((item) => (item.id === site.id ? { ...item, status: nextStatus } : item))
    );

    try {
      const response = await websiteService.update(site.id, { status: nextStatus });
      const updated = response?.data?.website;
      if (updated?.id) {
        setWebsites((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      }
      toast.success(`“${site.name}” set to ${nextStatus}.`);
    } catch (error) {
      // Roll back optimistic change.
      setWebsites((prev) =>
        prev.map((item) => (item.id === site.id ? { ...item, status: prevStatus } : item))
      );
      const message = getFriendlyError(error, 'Unable to update website status.');
      setToggleError(message);
      toast.error(message);
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[site.id];
        return next;
      });
    }
  };

  const websiteCountLabel = useMemo(() => {
    const count = websites.length;
    return `${count} website${count === 1 ? '' : 's'}`;
  }, [websites.length]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Websites"
        description="Manage the websites in your workspace."
        action={
          <>
            <Button
              variant="secondary"
              onClick={() => loadWebsites({ silent: true })}
              disabled={isLoading || isRefreshing}
              loading={isRefreshing}
              icon={RefreshCw}
            >
              Refresh
            </Button>
            <Button onClick={openCreate} icon={Plus}>
              Add website
            </Button>
          </>
        }
      />

      {toggleError ? (
        <Alert tone="error" title="Could not update status">
          {toggleError}
        </Alert>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-gray-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-gray-900">All websites</p>
            <p className="text-xs text-gray-500">{isLoading ? 'Loading...' : websiteCountLabel}</p>
          </div>
          <div className="relative w-full sm:max-w-xs">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name or URL..."
              className="block h-9 w-full rounded-md border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 outline-none transition placeholder:text-gray-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
              aria-label="Search websites"
            />
          </div>
        </div>

        {isLoading ? (
          <div className="px-5 py-12">
            <LoadingSpinner label="Loading websites..." />
          </div>
        ) : loadError ? (
          <div className="p-5">
            <ErrorState
              title="Could not load websites"
              message={loadError}
              onRetry={() => loadWebsites()}
              retryLabel="Reload websites"
            />
          </div>
        ) : websites.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No websites yet"
            description="Add a website to start managing it in FlowPilot. Your plan determines how many websites you can add."
            action={
              <Button onClick={openCreate} icon={Plus}>
                Add your first website
              </Button>
            }
          />
        ) : filteredWebsites.length === 0 ? (
          <EmptyState
            icon={Search}
            title="No matching websites"
            description="No websites match your search."
            action={
              <Button variant="secondary" onClick={() => setSearch('')}>
                Clear search
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Website
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Status
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Schedule
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Score
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Last audit
                  </th>
                  <th scope="col" className="px-5 py-3 text-right text-xs font-medium text-gray-500">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {filteredWebsites.map((site) => {
                  const isToggling = Boolean(togglingIds[site.id]);
                  const isActive = site.status === 'active';
                  return (
                    <tr key={site.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5">
                        <div className="min-w-0 max-w-[320px]">
                          <Link
                            to={`/websites/${site.id}`}
                            className="block truncate text-sm font-medium text-gray-900 hover:text-brand-700"
                          >
                            {site.name}
                          </Link>
                          <a
                            href={site.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs text-gray-500 hover:text-brand-700"
                            title={site.url}
                          >
                            <span className="truncate">{site.url}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                          </a>
                          <div className="mt-1">
                            <StatusBadge
                              value={site.verificationStatus}
                              tone={toneForVerificationStatus(site.verificationStatus)}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1.5">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isActive}
                              aria-label={`Toggle ${site.name} active status`}
                              disabled={isToggling || site.isPausedByPlan}
                              onClick={() => handleToggleStatus(site)}
                              title={
                                site.isPausedByPlan
                                  ? 'Paused by plan limit. Upgrade to reactivate.'
                                  : isActive
                                    ? 'Click to pause'
                                    : 'Click to activate'
                              }
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-brand-600/30 ${
                                isActive ? 'bg-brand-600' : 'bg-gray-300'
                              } ${isToggling || site.isPausedByPlan ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                            >
                              <span
                                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                  isActive ? 'translate-x-4' : 'translate-x-0'
                                }`}
                              />
                            </button>
                            <StatusBadge value={site.status} tone={toneForWebsiteStatus(site.status)} />
                          </div>
                          {site.isPausedByPlan ? <StatusBadge tone="amber" label="Paused by plan" /> : null}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge
                          tone="slate"
                          label={SCHEDULE_LABELS[site.schedule] || 'Daily'}
                        />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm font-medium tabular-nums text-gray-900">
                        {Number.isFinite(site.latestScore) ? (
                          <Link to={`/websites/${site.id}`} className="hover:text-brand-700">
                            {site.latestScore}/100
                          </Link>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm text-gray-600">
                        {site.lastAuditAt ? formatDateShort(site.lastAuditAt) : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Link
                            to={`/websites/${site.id}`}
                            className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50 hover:text-gray-900"
                            aria-label={`View audit details for ${site.name}`}
                          >
                            Details
                            <ArrowRight className="h-3 w-3" aria-hidden="true" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => setAiTarget(site)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-brand-700 transition-colors hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800"
                            aria-label={`AI suggestions for ${site.name}`}
                          >
                            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                            AI
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(site)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50 hover:text-gray-900"
                            aria-label={`Edit ${site.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(site)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                            aria-label={`Delete ${site.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!isLoading && !loadError && websites.length > 0 ? (
          <div className="border-t border-gray-200 bg-gray-50/50 px-5 py-3 text-xs text-gray-500">
            Showing {filteredWebsites.length} of {websites.length} website{websites.length === 1 ? '' : 's'}.
          </div>
        ) : null}
      </Card>

      <Alert tone="info">
        Website URLs are validated for public access. Changing a URL resets verification status to pending.
      </Alert>

      <WebsiteFormModal
        isOpen={formOpen}
        mode={formMode}
        initialWebsite={activeWebsite}
        currentPlan={currentPlan}
        isSubmitting={isSubmitting}
        serverFieldErrors={formServerErrors}
        onClose={closeForm}
        onSubmit={handleSubmit}
      />

      <AiSuggestionsModal
        isOpen={Boolean(aiTarget)}
        website={aiTarget}
        onClose={() => setAiTarget(null)}
      />

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete website"
        description={
          deleteTarget
            ? `Delete “${deleteTarget.name}” (${deleteTarget.url})? This removes it from your account.`
            : ''
        }
        confirmLabel="Delete website"
        tone="danger"
        isConfirming={isDeleting}
        onClose={() => {
          if (!isDeleting) setDeleteTarget(null);
        }}
        onConfirm={handleDelete}
      />
    </div>
  );
}
