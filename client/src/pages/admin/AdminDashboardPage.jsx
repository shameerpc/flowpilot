import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Globe,
  CreditCard,
  ReceiptText,
  ScrollText,
  Clock,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Search,
  Eye,
} from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import ConfirmDialog from '../../components/common/ConfirmDialog';
import Modal from '../../components/common/Modal';
import StatusBadge from '../../components/common/StatusBadge';
import StatCard from '../../components/dashboard/StatCard';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import { adminService } from '../../services/adminService';
import { useAuth } from '../../context/useAuth';
import {
  toneForSubscriptionStatus,
  toneForVerificationStatus,
  toneForWebsiteStatus,
} from '../../utils/statusTone';
import { formatDate, formatDateShort, getApiErrorMessage } from '../../utils/format';

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'websites', label: 'Websites', icon: Globe },
  { id: 'subscriptions', label: 'Subscriptions', icon: CreditCard },
  { id: 'payments', label: 'Payments', icon: ReceiptText },
  { id: 'audit-logs', label: 'Audit Logs', icon: ScrollText },
  { id: 'cron', label: 'Cron Jobs', icon: Clock },
];

const PAGE_SIZE = 15;

function formatInrFromPaise(amountPaise) {
  if (!Number.isFinite(amountPaise)) return '—';
  const rupees = amountPaise / 100;
  return `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: rupees % 1 === 0 ? 0 : 2 })}`;
}

function PaginationBar({ pagination, onPageChange }) {
  if (!pagination || pagination.total === 0) return null;
  return (
    <div className="flex flex-col gap-3 border-t border-gray-200 bg-gray-50/50 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-gray-500">
        Page {pagination.page} of {pagination.totalPages} ({pagination.total} record
        {pagination.total === 1 ? '' : 's'})
      </p>
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={ChevronLeft}
          disabled={pagination.page <= 1}
          onClick={() => onPageChange(Math.max(1, pagination.page - 1))}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={pagination.page >= pagination.totalPages}
          onClick={() => onPageChange(Math.min(pagination.totalPages, pagination.page + 1))}
        >
          Next
          <ChevronRight className="ml-1 inline h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function toneForPaymentStatus(status) {
  if (status === 'paid') return 'green';
  if (status === 'pending' || status === 'created') return 'amber';
  if (status === 'failed') return 'red';
  return 'slate';
}

function toneForJobStatus(status) {
  if (status === 'success') return 'green';
  if (status === 'running') return 'amber';
  if (status === 'failure') return 'red';
  return 'slate';
}

export default function AdminDashboardPage() {
  const { user: currentAdmin } = useAuth();
  const [activeTab, setActiveTab] = useState('overview');
  const [reloadKey, setReloadKey] = useState(0);

  // Filters & pagination per tab
  const [userSearchInput, setUserSearchInput] = useState('');
  const [userQuery, setUserQuery] = useState({ page: 1, search: '', role: '', isActive: '', plan: '' });
  const [websiteSearchInput, setWebsiteSearchInput] = useState('');
  const [websiteQuery, setWebsiteQuery] = useState({ page: 1, search: '', status: '', verificationStatus: '' });
  const [subQuery, setSubQuery] = useState({ page: 1, plan: '', status: '', billingCycle: '' });
  const [payQuery, setPayQuery] = useState({ page: 1, status: '', plan: '', billingCycle: '' });
  const [auditActionInput, setAuditActionInput] = useState('');
  const [auditQuery, setAuditQuery] = useState({ page: 1, action: '', resourceType: '', status: '' });

  // Data store per tab
  const [overview, setOverview] = useState(null);
  const [usersData, setUsersData] = useState({ users: [], pagination: null });
  const [websitesData, setWebsitesData] = useState({ websites: [], pagination: null });
  const [subsData, setSubsData] = useState({ subscriptions: [], pagination: null });
  const [paymentsData, setPaymentsData] = useState({ payments: [], pagination: null });
  const [auditData, setAuditData] = useState({ logs: [], pagination: null });
  const [cronData, setCronData] = useState(null);

  const [loadedKey, setLoadedKey] = useState(null);
  const [error, setError] = useState(null);

  // User details modal & status toggle dialog
  const [userDetail, setUserDetail] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [statusTarget, setStatusTarget] = useState(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  const activeQueryKey = JSON.stringify({
    activeTab,
    reloadKey,
    userQuery: activeTab === 'users' ? userQuery : null,
    websiteQuery: activeTab === 'websites' ? websiteQuery : null,
    subQuery: activeTab === 'subscriptions' ? subQuery : null,
    payQuery: activeTab === 'payments' ? payQuery : null,
    auditQuery: activeTab === 'audit-logs' ? auditQuery : null,
  });

  const isLoading = loadedKey !== activeQueryKey;

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        if (activeTab === 'overview') {
          const res = await adminService.getOverview();
          if (!active) return;
          setOverview(res?.data?.overview || null);
        } else if (activeTab === 'users') {
          const res = await adminService.getUsers({ ...userQuery, limit: PAGE_SIZE });
          if (!active) return;
          setUsersData(res?.data || { users: [], pagination: null });
        } else if (activeTab === 'websites') {
          const res = await adminService.getWebsites({ ...websiteQuery, limit: PAGE_SIZE });
          if (!active) return;
          setWebsitesData(res?.data || { websites: [], pagination: null });
        } else if (activeTab === 'subscriptions') {
          const res = await adminService.getSubscriptions({ ...subQuery, limit: PAGE_SIZE });
          if (!active) return;
          setSubsData(res?.data || { subscriptions: [], pagination: null });
        } else if (activeTab === 'payments') {
          const res = await adminService.getPayments({ ...payQuery, limit: PAGE_SIZE });
          if (!active) return;
          setPaymentsData(res?.data || { payments: [], pagination: null });
        } else if (activeTab === 'audit-logs') {
          const res = await adminService.getAuditLogs({ ...auditQuery, limit: PAGE_SIZE });
          if (!active) return;
          setAuditData(res?.data || { logs: [], pagination: null });
        } else if (activeTab === 'cron') {
          const res = await adminService.getCronStatus();
          if (!active) return;
          setCronData(res?.data?.cron || null);
        }
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(getApiErrorMessage(err, 'Unable to load admin data.'));
      } finally {
        if (active) setLoadedKey(activeQueryKey);
      }
    };

    load();
    return () => {
      active = false;
    };
  }, [activeTab, activeQueryKey, userQuery, websiteQuery, subQuery, payQuery, auditQuery]);

  const handleOpenUserDetail = async (userId) => {
    setIsLoadingDetail(true);
    setUserDetail({ loading: true });
    try {
      const res = await adminService.getUserById(userId);
      setUserDetail(res?.data || null);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Unable to load user details.'));
      setUserDetail(null);
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusTarget || isUpdatingStatus) return;
    setIsUpdatingStatus(true);
    try {
      const nextActive = !statusTarget.isActive;
      const res = await adminService.updateUserStatus(statusTarget.id, nextActive);
      const updated = res?.data?.user;
      if (updated?.id) {
        setUsersData((prev) => ({
          ...prev,
          users: prev.users.map((u) => (u.id === updated.id ? updated : u)),
        }));
      }
      toast.success(nextActive ? 'User account activated.' : 'User account deactivated.');
      setStatusTarget(null);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Unable to update user status.'));
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin console"
        description="System overview, user management, subscriptions, payments, audit trail, and scheduled jobs."
        action={
          <Button
            variant="secondary"
            icon={RefreshCw}
            loading={isLoading}
            onClick={() => {
              setError(null);
              setReloadKey((k) => k + 1);
            }}
          >
            Refresh
          </Button>
        }
      />

      {/* Navigation tabs */}
      <div className="overflow-x-auto border-b border-gray-200">
        <nav className="-mb-px flex gap-1" aria-label="Admin sections">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setError(null);
                  setActiveTab(id);
                }}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'border-brand-600 text-brand-700'
                    : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-800'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>
      </div>

      {isLoading ? (
        <Card className="px-6 py-14">
          <div className="flex justify-center">
            <LoadingSpinner label="Loading admin data..." />
          </div>
        </Card>
      ) : error ? (
        <ErrorState
          title="Could not load admin view"
          message={error}
          onRetry={() => {
            setError(null);
            setReloadKey((k) => k + 1);
          }}
        />
      ) : activeTab === 'overview' && overview ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Total users"
              value={overview.users.total}
              note={`${overview.users.active} active, ${overview.users.inactive} inactive (${overview.users.admins} admin)`}
              icon={Users}
            />
            <StatCard
              label="Total websites"
              value={overview.websites.total}
              note={`${overview.websites.active} active, ${overview.websites.verified} verified`}
              icon={Globe}
            />
            <StatCard
              label="Active subscriptions"
              value={overview.subscriptions.active}
              note={`${overview.subscriptions.pro} Pro, ${overview.subscriptions.business} Business`}
              icon={CreditCard}
            />
            <StatCard
              label="Verified revenue (Test Mode)"
              value={formatInrFromPaise(overview.payments.revenuePaise)}
              note={`${overview.payments.paid} paid, ${overview.payments.failed} failed, ${overview.payments.pending} pending`}
              icon={ReceiptText}
            />
          </div>

          <div className="grid gap-6 md:grid-cols-3">
            <Card>
              <CardHeader title="Websites breakdown" />
              <CardContent>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-gray-600">Active</dt><dd className="font-medium tabular-nums">{overview.websites.active}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Inactive</dt><dd className="font-medium tabular-nums">{overview.websites.inactive}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Verified</dt><dd className="font-medium tabular-nums">{overview.websites.verified}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Pending</dt><dd className="font-medium tabular-nums">{overview.websites.pending}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Failed</dt><dd className="font-medium tabular-nums">{overview.websites.failed}</dd></div>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader title="Subscriptions breakdown" />
              <CardContent>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-gray-600">Active</dt><dd className="font-medium tabular-nums">{overview.subscriptions.active}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Pro (active)</dt><dd className="font-medium tabular-nums">{overview.subscriptions.pro}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Business (active)</dt><dd className="font-medium tabular-nums">{overview.subscriptions.business}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Expired</dt><dd className="font-medium tabular-nums">{overview.subscriptions.expired}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Cancelled</dt><dd className="font-medium tabular-nums">{overview.subscriptions.cancelled}</dd></div>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader title="Payments breakdown" />
              <CardContent>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-gray-600">Total orders</dt><dd className="font-medium tabular-nums">{overview.payments.total}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Paid</dt><dd className="font-medium tabular-nums">{overview.payments.paid}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Pending</dt><dd className="font-medium tabular-nums">{overview.payments.pending}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Failed</dt><dd className="font-medium tabular-nums">{overview.payments.failed}</dd></div>
                  <div className="flex justify-between"><dt className="text-gray-600">Cancelled</dt><dd className="font-medium tabular-nums">{overview.payments.cancelled}</dd></div>
                </dl>
              </CardContent>
            </Card>
          </div>
        </div>
      ) : activeTab === 'users' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-gray-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setUserQuery((q) => ({ ...q, page: 1, search: userSearchInput.trim() }));
              }}
              className="flex w-full gap-2 lg:max-w-sm"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
                <input
                  type="search"
                  value={userSearchInput}
                  onChange={(e) => setUserSearchInput(e.target.value)}
                  placeholder="Search name or email..."
                  aria-label="Search users"
                  className="block h-9 w-full rounded-md border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
                />
              </div>
              <Button type="submit" variant="secondary">Search</Button>
            </form>
            <div className="flex flex-wrap gap-2">
              <select
                value={userQuery.role}
                onChange={(e) => setUserQuery((q) => ({ ...q, page: 1, role: e.target.value }))}
                aria-label="Filter users by role"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All roles</option>
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
              <select
                value={userQuery.isActive}
                onChange={(e) => setUserQuery((q) => ({ ...q, page: 1, isActive: e.target.value }))}
                aria-label="Filter users by status"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All statuses</option>
                <option value="true">Active</option>
                <option value="false">Inactive</option>
              </select>
              <select
                value={userQuery.plan}
                onChange={(e) => setUserQuery((q) => ({ ...q, page: 1, plan: e.target.value }))}
                aria-label="Filter users by plan"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All plans</option>
                <option value="free">Free</option>
                <option value="pro">Pro</option>
                <option value="business">Business</option>
              </select>
            </div>
          </div>

          {usersData.users.length === 0 ? (
            <EmptyState icon={Users} title="No users found" description="No users match the current filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">User</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Role</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Plan</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Joined</th>
                    <th scope="col" className="px-5 py-3 text-right text-xs font-medium text-gray-500">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {usersData.users.map((u) => {
                    const isSelf = currentAdmin?.id === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-gray-50/70">
                        <td className="px-5 py-3.5">
                          <p className="text-sm font-medium text-gray-900">{u.name}</p>
                          <p className="text-xs text-gray-500">{u.email}</p>
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <StatusBadge value={u.role} tone={u.role === 'admin' ? 'dark' : 'slate'} />
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap text-sm capitalize text-gray-700">
                          {u.subscriptionPlan}
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <StatusBadge
                            tone={u.isActive ? 'green' : 'red'}
                            label={u.isActive ? 'Active' : 'Inactive'}
                          />
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                          {formatDateShort(u.createdAt)}
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={Eye}
                              onClick={() => handleOpenUserDetail(u.id)}
                            >
                              Details
                            </Button>
                            <Button
                              variant={u.isActive ? 'dangerGhost' : 'secondary'}
                              size="sm"
                              disabled={isSelf && u.isActive}
                              title={isSelf && u.isActive ? 'You cannot disable your own account' : undefined}
                              onClick={() => setStatusTarget(u)}
                            >
                              {u.isActive ? 'Deactivate' : 'Activate'}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar
            pagination={usersData.pagination}
            onPageChange={(page) => setUserQuery((q) => ({ ...q, page }))}
          />
        </Card>
      ) : activeTab === 'websites' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-gray-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setWebsiteQuery((q) => ({ ...q, page: 1, search: websiteSearchInput.trim() }));
              }}
              className="flex w-full gap-2 lg:max-w-sm"
            >
              <input
                type="search"
                value={websiteSearchInput}
                onChange={(e) => setWebsiteSearchInput(e.target.value)}
                placeholder="Search name or URL..."
                aria-label="Search websites"
                className="block h-9 w-full rounded-md border border-gray-300 bg-white px-3 text-sm outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
              />
              <Button type="submit" variant="secondary">Search</Button>
            </form>
            <div className="flex flex-wrap gap-2">
              <select
                value={websiteQuery.status}
                onChange={(e) => setWebsiteQuery((q) => ({ ...q, page: 1, status: e.target.value }))}
                aria-label="Filter websites by status"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              <select
                value={websiteQuery.verificationStatus}
                onChange={(e) => setWebsiteQuery((q) => ({ ...q, page: 1, verificationStatus: e.target.value }))}
                aria-label="Filter websites by verification"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All verification</option>
                <option value="verified">Verified</option>
                <option value="pending">Pending</option>
                <option value="failed">Failed</option>
              </select>
            </div>
          </div>
          {websitesData.websites.length === 0 ? (
            <EmptyState icon={Globe} title="No websites found" description="No websites match the current filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Website</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Owner</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Verification</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {websitesData.websites.map((w) => (
                    <tr key={w.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5">
                        <p className="text-sm font-medium text-gray-900">{w.name}</p>
                        <p className="max-w-[260px] truncate text-xs text-gray-500">{w.url}</p>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-gray-600">
                        <p className="font-medium text-gray-800">{w.owner?.name || '—'}</p>
                        <p>{w.owner?.email || '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={w.status} tone={toneForWebsiteStatus(w.status)} />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={w.verificationStatus} tone={toneForVerificationStatus(w.verificationStatus)} />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        {formatDateShort(w.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar
            pagination={websitesData.pagination}
            onPageChange={(page) => setWebsiteQuery((q) => ({ ...q, page }))}
          />
        </Card>
      ) : activeTab === 'subscriptions' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap gap-2 border-b border-gray-200 px-5 py-4">
            <select
              value={subQuery.plan}
              onChange={(e) => setSubQuery((q) => ({ ...q, page: 1, plan: e.target.value }))}
              aria-label="Filter subscriptions by plan"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
            >
              <option value="">All plans</option>
              <option value="free">Free</option>
              <option value="pro">Pro</option>
              <option value="business">Business</option>
            </select>
            <select
              value={subQuery.status}
              onChange={(e) => setSubQuery((q) => ({ ...q, page: 1, status: e.target.value }))}
              aria-label="Filter subscriptions by status"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="expired">Expired</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <select
              value={subQuery.billingCycle}
              onChange={(e) => setSubQuery((q) => ({ ...q, page: 1, billingCycle: e.target.value }))}
              aria-label="Filter subscriptions by billing cycle"
              className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
            >
              <option value="">All cycles</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
          </div>
          {subsData.subscriptions.length === 0 ? (
            <EmptyState icon={CreditCard} title="No subscriptions found" description="No subscriptions match the current filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">User</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Plan</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Provider</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Audits used</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">End date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {subsData.subscriptions.map((s) => (
                    <tr key={s.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5 text-xs text-gray-600">
                        <p className="font-medium text-gray-900">{s.user?.name || '—'}</p>
                        <p>{s.user?.email || '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm capitalize text-gray-800">
                        {s.plan} ({s.billingCycle})
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={s.status} tone={toneForSubscriptionStatus(s.status, s.status === 'active')} />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        {s.paymentProvider || '—'}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm tabular-nums text-gray-700">
                        {s.auditsUsedThisMonth}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        {s.endDate ? formatDateShort(s.endDate) : 'No end date'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar
            pagination={subsData.pagination}
            onPageChange={(page) => setSubQuery((q) => ({ ...q, page }))}
          />
        </Card>
      ) : activeTab === 'payments' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-5 py-4">
            <div className="flex flex-wrap gap-2">
              <select
                value={payQuery.status}
                onChange={(e) => setPayQuery((q) => ({ ...q, page: 1, status: e.target.value }))}
                aria-label="Filter payments by status"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All statuses</option>
                <option value="paid">Paid</option>
                <option value="pending">Pending</option>
                <option value="created">Created</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <select
                value={payQuery.plan}
                onChange={(e) => setPayQuery((q) => ({ ...q, page: 1, plan: e.target.value }))}
                aria-label="Filter payments by plan"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All plans</option>
                <option value="pro">Pro</option>
                <option value="business">Business</option>
              </select>
              <select
                value={payQuery.billingCycle}
                onChange={(e) => setPayQuery((q) => ({ ...q, page: 1, billingCycle: e.target.value }))}
                aria-label="Filter payments by billing cycle"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All cycles</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>
            <p className="text-xs text-gray-500">Read-only records. Subscriptions activate only via verified Razorpay signatures/webhooks.</p>
          </div>
          {paymentsData.payments.length === 0 ? (
            <EmptyState icon={ReceiptText} title="No payments found" description="No payment orders match the current filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">User</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Plan</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Amount</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Order / Payment</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {paymentsData.payments.map((p) => (
                    <tr key={p.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5 text-xs text-gray-600">
                        <p className="font-medium text-gray-900">{p.user?.name || '—'}</p>
                        <p>{p.user?.email || '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm capitalize text-gray-800">
                        {p.plan} ({p.billingCycle})
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm tabular-nums text-gray-800">
                        {formatInrFromPaise(p.amount)}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={p.status} tone={toneForPaymentStatus(p.status)} />
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-gray-500">
                        <p>{p.orderId}</p>
                        {p.paymentId ? <p className="text-gray-400">{p.paymentId}</p> : null}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        {formatDate(p.paidAt || p.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar
            pagination={paymentsData.pagination}
            onPageChange={(page) => setPayQuery((q) => ({ ...q, page }))}
          />
        </Card>
      ) : activeTab === 'audit-logs' ? (
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-gray-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setAuditQuery((q) => ({ ...q, page: 1, action: auditActionInput.trim() }));
              }}
              className="flex w-full gap-2 lg:max-w-sm"
            >
              <input
                type="search"
                value={auditActionInput}
                onChange={(e) => setAuditActionInput(e.target.value)}
                placeholder="Filter by action..."
                aria-label="Filter admin audit logs by action"
                className="block h-9 w-full rounded-md border border-gray-300 bg-white px-3 text-sm outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/15"
              />
              <Button type="submit" variant="secondary">Filter</Button>
            </form>
            <div className="flex flex-wrap gap-2">
              <select
                value={auditQuery.resourceType}
                onChange={(e) => setAuditQuery((q) => ({ ...q, page: 1, resourceType: e.target.value }))}
                aria-label="Filter audit logs by resource"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All resources</option>
                <option value="user">User / Auth</option>
                <option value="website">Website</option>
                <option value="subscription">Subscription</option>
                <option value="payment">Payment</option>
                <option value="ai_suggestion">AI Suggestion</option>
                <option value="system">System / Cron</option>
              </select>
              <select
                value={auditQuery.status}
                onChange={(e) => setAuditQuery((q) => ({ ...q, page: 1, status: e.target.value }))}
                aria-label="Filter audit logs by status"
                className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-700"
              >
                <option value="">All statuses</option>
                <option value="success">Success</option>
                <option value="failure">Failure</option>
              </select>
            </div>
          </div>
          {auditData.logs.length === 0 ? (
            <EmptyState icon={ScrollText} title="No audit logs found" description="No events match the current filters." />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Action</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Actor</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Resource</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {auditData.logs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5 font-mono text-xs text-gray-900">{entry.action}</td>
                      <td className="px-5 py-3.5 text-xs text-gray-600">
                        <p>{entry.actorEmail || entry.actorRole || 'system'}</p>
                        {entry.ipAddress ? <p className="text-[11px] text-gray-400">IP: {entry.ipAddress}</p> : null}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={entry.status} tone={entry.status === 'success' ? 'green' : 'red'} />
                      </td>
                      <td className="px-5 py-3.5 text-xs text-gray-600">
                        {entry.resourceType}
                        {entry.resourceId ? <span className="ml-1 font-mono text-[11px] text-gray-400">({entry.resourceId})</span> : null}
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
          <PaginationBar
            pagination={auditData.pagination}
            onPageChange={(page) => setAuditQuery((q) => ({ ...q, page }))}
          />
        </Card>
      ) : activeTab === 'cron' && cronData ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Card><CardContent><p className="text-xs text-gray-500">Scheduler</p><p className="mt-1 text-base font-semibold text-gray-900">{cronData.enabled ? 'Enabled' : 'Disabled'}</p></CardContent></Card>
            <Card><CardContent><p className="text-xs text-gray-500">Runtime state</p><p className="mt-1 text-base font-semibold text-gray-900">{cronData.started ? 'Running' : 'Stopped'} ({cronData.inFlightCount} in flight)</p></CardContent></Card>
            <Card><CardContent><p className="text-xs text-gray-500">Timezone</p><p className="mt-1 text-base font-semibold text-gray-900">{cronData.timezone}</p></CardContent></Card>
          </div>
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Job</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Schedule</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Last status</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Runs</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Last completed</th>
                    <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">Last error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {cronData.jobs.map((job) => (
                    <tr key={job.name} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5">
                        <p className="font-mono text-xs font-medium text-gray-900">{job.name}</p>
                        {job.isLocked ? <p className="text-[11px] text-amber-700">Locked by {job.lockedBy}</p> : null}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap font-mono text-xs text-gray-600">
                        {job.schedule || '—'}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <StatusBadge value={job.lastStatus} tone={toneForJobStatus(job.lastStatus)} />
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-sm tabular-nums text-gray-700">
                        {job.runCount}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        {job.lastCompletedAt ? formatDate(job.lastCompletedAt) : 'Never'}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-red-700">
                        {job.lastError || <span className="text-gray-400">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : null}

      {/* User details modal */}
      <Modal
        isOpen={Boolean(userDetail)}
        onClose={() => setUserDetail(null)}
        title="User details"
        maxWidth="max-w-lg"
      >
        {isLoadingDetail || userDetail?.loading ? (
          <div className="flex justify-center py-8"><LoadingSpinner label="Loading user..." /></div>
        ) : userDetail?.user ? (
          <dl className="divide-y divide-gray-100 text-sm">
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Name</dt><dd className="font-medium text-gray-900">{userDetail.user.name}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Email</dt><dd className="font-medium text-gray-900">{userDetail.user.email}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Role</dt><dd className="capitalize text-gray-900">{userDetail.user.role}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Status</dt><dd><StatusBadge tone={userDetail.user.isActive ? 'green' : 'red'} label={userDetail.user.isActive ? 'Active' : 'Inactive'} /></dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Plan</dt><dd className="capitalize text-gray-900">{userDetail.subscription?.plan || userDetail.user.subscriptionPlan}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Websites</dt><dd className="tabular-nums text-gray-900">{userDetail.stats?.websiteCount ?? 0}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Payments</dt><dd className="tabular-nums text-gray-900">{userDetail.stats?.paymentCount ?? 0}</dd></div>
            <div className="flex justify-between py-2.5"><dt className="text-gray-500">Joined</dt><dd className="text-gray-900">{formatDate(userDetail.user.createdAt)}</dd></div>
          </dl>
        ) : null}
      </Modal>

      {/* Deactivate/activate confirmation */}
      <ConfirmDialog
        isOpen={Boolean(statusTarget)}
        title={statusTarget?.isActive ? 'Deactivate user account' : 'Activate user account'}
        description={
          statusTarget
            ? statusTarget.isActive
              ? `Deactivate ${statusTarget.email}? Their active sessions will be revoked immediately.`
              : `Re-activate ${statusTarget.email} so they can sign in again?`
            : ''
        }
        confirmLabel={statusTarget?.isActive ? 'Deactivate' : 'Activate'}
        tone={statusTarget?.isActive ? 'danger' : 'primary'}
        isConfirming={isUpdatingStatus}
        onClose={() => {
          if (!isUpdatingStatus) setStatusTarget(null);
        }}
        onConfirm={handleConfirmStatusChange}
      />
    </div>
  );
}
