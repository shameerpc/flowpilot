import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollText, RefreshCw, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import StatusBadge from '../../components/common/StatusBadge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import { Card } from '../../components/ui/Card';
import { auditLogService } from '../../services/auditLogService';
import { formatDate, getApiErrorMessage } from '../../utils/format';

const RESOURCE_OPTIONS = [
  { value: '', label: 'All resources' },
  { value: 'user', label: 'Account / Auth' },
  { value: 'website', label: 'Websites' },
  { value: 'subscription', label: 'Subscriptions' },
  { value: 'payment', label: 'Payments' },
  { value: 'ai_suggestion', label: 'AI Suggestions' },
  { value: 'audit_log', label: 'Audit Logs' },
  { value: 'system', label: 'System' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'success', label: 'Success' },
  { value: 'failure', label: 'Failure' },
];

const ACTION_LABELS = {
  'auth.register': 'Account registered',
  'auth.login.success': 'Signed in',
  'auth.login.failed': 'Sign-in failed',
  'auth.logout': 'Signed out',
  'auth.password_reset.requested': 'Password reset requested',
  'auth.password_reset.completed': 'Password reset completed',
  'auth.token.refresh_replay': 'Refresh token replay blocked',
  'website.created': 'Website added',
  'website.updated': 'Website updated',
  'website.deleted': 'Website deleted',
  'subscription.upgraded': 'Subscription updated',
};

function formatActionLabel(action) {
  if (!action) return 'Unknown event';
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  return action
    .replace(/[._]/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatResourceLabel(resourceType) {
  const match = RESOURCE_OPTIONS.find((item) => item.value === resourceType);
  return match ? match.label : resourceType || '—';
}

function summarizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return '—';
  const entries = Object.entries(metadata).filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (entries.length === 0) return '—';
  return entries
    .slice(0, 3)
    .map(([key, value]) => {
      const formatted = Array.isArray(value) ? value.join(', ') : String(value);
      return `${key}: ${formatted}`;
    })
    .join(' · ');
}

const PAGE_LIMIT = 15;

export default function AuditLogsPage() {
  const [logs, setLogs] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_LIMIT, total: 0, totalPages: 1 });
  const [resourceType, setResourceType] = useState('');
  const [status, setStatus] = useState('');
  const [actionInput, setActionInput] = useState('');
  const [appliedAction, setAppliedAction] = useState('');
  const [page, setPage] = useState(1);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const requestRef = useRef(0);

  useEffect(() => {
    const requestId = ++requestRef.current;
    let active = true;

    const run = async () => {
      try {
        const response = await auditLogService.list({
          page,
          limit: PAGE_LIMIT,
          resourceType: resourceType || undefined,
          status: status || undefined,
          action: appliedAction || undefined,
        });
        if (!active || requestId !== requestRef.current) return;

        const payload = response?.data || {};
        setLogs(Array.isArray(payload.logs) ? payload.logs : []);
        setPagination(
          payload.pagination || { page, limit: PAGE_LIMIT, total: 0, totalPages: 1 }
        );
        setError(null);
      } catch (err) {
        if (!active || requestId !== requestRef.current) return;
        const message = getApiErrorMessage(err, 'Unable to load activity logs.');
        setError(message);
      } finally {
        if (active && requestId === requestRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    };

    run();

    return () => {
      active = false;
    };
  }, [page, resourceType, status, appliedAction, reloadKey]);

  const handleRefresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    setIsRefreshing(true);
    try {
      const response = await auditLogService.list({
        page,
        limit: PAGE_LIMIT,
        resourceType: resourceType || undefined,
        status: status || undefined,
        action: appliedAction || undefined,
      });
      if (requestId !== requestRef.current) return;
      const payload = response?.data || {};
      setLogs(Array.isArray(payload.logs) ? payload.logs : []);
      setPagination(
        payload.pagination || { page, limit: PAGE_LIMIT, total: 0, totalPages: 1 }
      );
      setError(null);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      toast.error(getApiErrorMessage(err, 'Unable to load activity logs.'));
    } finally {
      if (requestId === requestRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [page, resourceType, status, appliedAction]);

  const handleRetry = () => {
    setError(null);
    setIsLoading(true);
    setReloadKey((k) => k + 1);
  };

  const handleActionSearch = (event) => {
    event.preventDefault();
    setIsLoading(true);
    setPage(1);
    setAppliedAction(actionInput.trim());
  };

  const clearFilters = () => {
    setIsLoading(true);
    setResourceType('');
    setStatus('');
    setActionInput('');
    setAppliedAction('');
    setPage(1);
  };

  const hasFilters = Boolean(resourceType || status || appliedAction);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity logs"
        description="Chronological record of your account, website, and subscription activity."
        action={
          <Button
            variant="secondary"
            onClick={handleRefresh}
            disabled={isLoading || isRefreshing}
            loading={isRefreshing}
            icon={RefreshCw}
          >
            Refresh
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-gray-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <form onSubmit={handleActionSearch} className="flex w-full gap-2 lg:max-w-sm">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                placeholder="Filter by action (e.g. website)"
                aria-label="Filter logs by action"
                className="block h-9 w-full rounded-md border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 outline-none transition placeholder:text-gray-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
              />
            </div>
            <Button type="submit" variant="secondary" size="md">
              Filter
            </Button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={resourceType}
              onChange={(e) => {
                setIsLoading(true);
                setResourceType(e.target.value);
                setPage(1);
              }}
              aria-label="Filter logs by resource type"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700 outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
            >
              {RESOURCE_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <select
              value={status}
              onChange={(e) => {
                setIsLoading(true);
                setStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filter logs by status"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700 outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            {hasFilters ? (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                Clear
              </Button>
            ) : null}
          </div>
        </div>

        {isLoading ? (
          <div className="px-5 py-12">
            <LoadingSpinner label="Loading activity logs..." />
          </div>
        ) : error ? (
          <div className="p-5">
            <ErrorState
              title="Could not load activity logs"
              message={error}
              onRetry={handleRetry}
              retryLabel="Reload logs"
            />
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title={hasFilters ? 'No matching logs' : 'No activity recorded yet'}
            description={
              hasFilters
                ? 'Try changing or clearing your filters.'
                : 'Important account, website, and subscription actions will appear here.'
            }
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : null
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Action
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Resource
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Status
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Details
                  </th>
                  <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                    Timestamp
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {logs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-gray-50/70">
                    <td className="px-5 py-3.5">
                      <p className="text-sm font-medium text-gray-900">{formatActionLabel(entry.action)}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-gray-500">{entry.action}</p>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <p className="text-sm text-gray-700">{formatResourceLabel(entry.resourceType)}</p>
                      {entry.resourceId ? (
                        <p className="mt-0.5 max-w-[140px] truncate font-mono text-[11px] text-gray-400" title={entry.resourceId}>
                          {entry.resourceId}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <StatusBadge
                        value={entry.status}
                        tone={entry.status === 'success' ? 'green' : 'red'}
                      />
                    </td>
                    <td className="px-5 py-3.5">
                      <p
                        className="max-w-[320px] truncate text-xs text-gray-600"
                        title={summarizeMetadata(entry.metadata)}
                      >
                        {summarizeMetadata(entry.metadata)}
                      </p>
                      {entry.ipAddress ? (
                        <p className="mt-0.5 text-[11px] text-gray-400">IP: {entry.ipAddress}</p>
                      ) : null}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                      {formatDate(entry.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!isLoading && !error && pagination.total > 0 ? (
          <div className="flex flex-col gap-3 border-t border-gray-200 bg-gray-50/50 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-gray-500">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} event
              {pagination.total === 1 ? '' : 's'})
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={ChevronLeft}
                disabled={pagination.page <= 1 || isRefreshing}
                onClick={() => {
                  setIsRefreshing(true);
                  setPage((p) => Math.max(1, p - 1));
                }}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={pagination.page >= pagination.totalPages || isRefreshing}
                onClick={() => {
                  setIsRefreshing(true);
                  setPage((p) => Math.min(pagination.totalPages, p + 1));
                }}
              >
                Next
                <ChevronRight className="ml-1 inline h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
