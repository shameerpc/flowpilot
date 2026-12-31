import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, ArrowRight, CreditCard } from 'lucide-react';
import toast from 'react-hot-toast';
import { authService } from '../../services/authService';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import StatusBadge from '../../components/common/StatusBadge';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import { formatDate, getApiErrorMessage } from '../../utils/format';

function formatLabel(value) {
  if (!value) return '—';
  const str = String(value);
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function Field({ label, children }) {
  return (
    <div className="py-3.5 sm:grid sm:grid-cols-3 sm:gap-4">
      <dt className="text-sm text-gray-500">{label}</dt>
      <dd className="mt-1 text-sm font-medium text-gray-900 sm:col-span-2 sm:mt-0">{children ?? '—'}</dd>
    </div>
  );
}

export default function ProfilePage() {
  const [profile, setProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const loadRequestRef = useRef(0);
  const didInitialLoadRef = useRef(false);

  const loadProfile = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++loadRequestRef.current;
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);

    try {
      const response = await authService.getMe();
      if (requestId !== loadRequestRef.current) return;
      setProfile(response?.data?.user ?? null);
      if (silent) toast.success('Profile refreshed.');
    } catch (err) {
      if (requestId !== loadRequestRef.current) return;
      const message = getApiErrorMessage(err, 'Unable to load your profile.');
      if (silent) toast.error(message);
      else setError(message);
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
    loadProfile();
  }, [loadProfile]);

  const displayUser = profile;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Profile"
        description="Your account details."
        action={
          <Button
            variant="secondary"
            onClick={() => loadProfile({ silent: true })}
            disabled={isLoading || isRefreshing}
            loading={isRefreshing}
            icon={RefreshCw}
          >
            Refresh
          </Button>
        }
      />

      {isLoading ? (
        <Card className="px-6 py-14">
          <div className="flex justify-center">
            <LoadingSpinner label="Loading profile..." />
          </div>
        </Card>
      ) : error && !displayUser ? (
        <ErrorState
          title="Could not load profile"
          message={error}
          onRetry={() => loadProfile()}
          retryLabel="Retry"
        />
      ) : !displayUser ? (
        <ErrorState
          title="Profile unavailable"
          message="No profile information was returned by the server."
          onRetry={() => loadProfile()}
          retryLabel="Reload profile"
        />
      ) : (
        <>
          <Card className="overflow-hidden">
            <div className="border-b border-gray-200 px-5 py-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gray-100 text-base font-semibold text-gray-700 ring-1 ring-inset ring-gray-200">
                    {(displayUser.name || displayUser.email || 'U').charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold text-gray-900">{displayUser.name || 'User'}</p>
                    <p className="truncate text-sm text-gray-500">{displayUser.email || '—'}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <StatusBadge
                        value={displayUser.role}
                        label={`Role: ${formatLabel(displayUser.role)}`}
                        tone={displayUser.role === 'admin' ? 'dark' : 'slate'}
                      />
                      <StatusBadge
                        value={displayUser.isActive ? 'active' : 'inactive'}
                        label={displayUser.isActive ? 'Active' : 'Inactive'}
                        tone={displayUser.isActive ? 'green' : 'red'}
                      />
                    </div>
                  </div>
                </div>
                <Link
                  to="/subscription"
                  className="inline-flex shrink-0 items-center gap-2 self-start rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 sm:self-center"
                >
                  <CreditCard className="h-4 w-4 text-gray-500" aria-hidden="true" />
                  Subscription
                  <ArrowRight className="h-3.5 w-3.5 text-gray-400" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="px-5">
              <dl className="divide-y divide-gray-100">
                <Field label="Full name">{displayUser.name || '—'}</Field>
                <Field label="Email">{displayUser.email || '—'}</Field>
                <Field label="Role">
                  <StatusBadge
                    value={displayUser.role}
                    label={formatLabel(displayUser.role)}
                    tone={displayUser.role === 'admin' ? 'dark' : 'slate'}
                  />
                </Field>
                <Field label="Account status">
                  <StatusBadge
                    value={displayUser.isActive ? 'active' : 'inactive'}
                    label={displayUser.isActive ? 'Active' : 'Inactive'}
                    tone={displayUser.isActive ? 'green' : 'red'}
                  />
                </Field>
                <Field label="Subscription plan">{formatLabel(displayUser.subscriptionPlan)}</Field>
                <Field label="Account created">{formatDate(displayUser.createdAt)}</Field>
                <Field label="Last updated">{formatDate(displayUser.updatedAt)}</Field>
              </dl>
            </div>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Alert tone="info" title="Read-only profile">
              Profile details are shown as returned by the API. Account editing is not available in this version.
            </Alert>
            <Card>
              <CardHeader title="Subscription" description="Plan and usage limits." />
              <CardContent className="text-sm text-gray-600">
                <p>
                  Your account plan is{' '}
                  <span className="font-medium text-gray-900">{formatLabel(displayUser.subscriptionPlan)}</span>.
                  View current limits and usage on the{' '}
                  <Link to="/subscription" className="font-medium text-brand-700 hover:text-brand-800">
                    Subscription page
                  </Link>
                  .
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
