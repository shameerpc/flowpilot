import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Globe, BarChart3, CheckCircle2, CreditCard } from 'lucide-react';
import toast from 'react-hot-toast';
import PageHeader from '../../components/common/PageHeader';
import LoadingSpinner from '../../components/common/LoadingSpinner';
import ErrorState from '../../components/common/ErrorState';
import StatusBadge from '../../components/common/StatusBadge';
import Modal from '../../components/common/Modal';
import { toneForSubscriptionStatus } from '../../utils/statusTone';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import UsageBar from '../../components/ui/UsageBar';
import { websiteService } from '../../services/websiteService';
import { subscriptionService } from '../../services/subscriptionService';
import { paymentService, loadRazorpayCheckoutScript } from '../../services/paymentService';
import { useAuth } from '../../context/useAuth';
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
function normalizePayments(response) {
  const payments = response?.data?.payments;
  return Array.isArray(payments) ? payments : [];
}
function formatPlanName(planId, plans) {
  const match = plans.find((p) => p.id === planId);
  if (match?.name) return match.name;
  if (!planId) return 'Unknown';
  return String(planId).charAt(0).toUpperCase() + String(planId).slice(1);
}

function formatInrFromPaise(amountPaise) {
  if (!Number.isFinite(amountPaise)) return '—';
  if (amountPaise === 0) return 'Free';
  const rupees = amountPaise / 100;
  return `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: rupees % 1 === 0 ? 0 : 2 })}`;
}

const PLAN_RANK = { free: 0, pro: 1, business: 2 };

function formatScheduleLabel(minutes) {
  if (minutes === 15) return 'Every 15 min';
  if (minutes === 60) return 'Hourly';
  return 'Daily';
}

function getPlanEntitlements(plan) {
  const maxLabel = plan.maxWebsites === null ? 'Unlimited websites' : `${plan.maxWebsites} website${plan.maxWebsites === 1 ? '' : 's'}`;
  const scheduleLabel = `${formatScheduleLabel(plan.shortestScheduleMinutes)} audit schedule`;
  const aiLabel = plan.aiSuggestions
    ? plan.queuePriority >= 3
      ? 'AI suggestions + Priority queue'
      : 'AI suggestions included'
    : 'No AI suggestions (audit report only)';
  return [maxLabel, scheduleLabel, aiLabel];
}

function toneForPaymentStatus(status) {
  if (status === 'paid') return 'green';
  if (status === 'pending' || status === 'created') return 'amber';
  if (status === 'failed') return 'red';
  return 'slate';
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
  const { user, refreshUser } = useAuth();
  const [subscription, setSubscription] = useState(null);
  const [plans, setPlans] = useState([]);
  const [payments, setPayments] = useState([]);
  const [paymentsError, setPaymentsError] = useState(null);
  const [websiteCount, setWebsiteCount] = useState(null);
  const [billingCycle, setBillingCycle] = useState('monthly');

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const [processingPlan, setProcessingPlan] = useState(null);
  const [mockOrder, setMockOrder] = useState(null);
  const [mockActionBusy, setMockActionBusy] = useState(null); // 'success' | 'failed' | 'cancelled' | null
  const [downgradeConfirmPlan, setDowngradeConfirmPlan] = useState(null);
  const [paymentFeedback, setPaymentFeedback] = useState(null); // { tone, title, message }

  const loadRequestRef = useRef(0);
  const didInitialLoadRef = useRef(false);

  const load = useCallback(async ({ silent = false, notify = true } = {}) => {
    const requestId = ++loadRequestRef.current;
    if (silent) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);
    setPaymentsError(null);

    const [subResult, plansResult, websitesResult, paymentsResult] = await Promise.allSettled([
      subscriptionService.getCurrent(),
      subscriptionService.getPlans(),
      websiteService.list(),
      paymentService.getHistory({ limit: 10 }),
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

    if (paymentsResult.status === 'fulfilled') {
      setPayments(normalizePayments(paymentsResult.value));
      setPaymentsError(null);
    } else {
      setPaymentsError(getApiErrorMessage(paymentsResult.reason, 'Unable to load payment history.'));
    }

    if (nextErrors.length > 0) {
      if (notify && (silent || subResult.status === 'fulfilled')) toast.error(nextErrors[0]);
    } else if (silent && notify) {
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

  const handleCheckout = async (plan) => {
    if (processingPlan || !plan?.id || plan.id === 'free') return;
    setProcessingPlan(plan.id);
    setPaymentFeedback(null);

    try {
      const orderResponse = await paymentService.createOrder({
        plan: plan.id,
        billingCycle,
      });
      const orderData = orderResponse?.data;

      // Simulated Mock Billing Provider: skip external Razorpay script completely.
      if (orderData?.provider === 'mock') {
        if (!orderData?.orderId) {
          throw new Error('Simulated payment order configuration is incomplete.');
        }
        setMockOrder({
          ...orderData,
          planName: plan.name,
        });
        return;
      }

      const scriptLoaded = await loadRazorpayCheckoutScript();
      if (!scriptLoaded || !window.Razorpay) {
        const msg = 'Unable to load Razorpay Checkout. Check your connection and try again.';
        setPaymentFeedback({ tone: 'error', title: 'Checkout unavailable', message: msg });
        toast.error(msg);
        setProcessingPlan(null);
        return;
      }

      const backendKey = typeof orderData?.keyId === 'string' ? orderData.keyId.trim() : '';
      const envKey =
        typeof import.meta.env.VITE_RAZORPAY_KEY_ID === 'string'
          ? import.meta.env.VITE_RAZORPAY_KEY_ID.trim()
          : '';

      if (backendKey && envKey && backendKey !== envKey) {
        console.warn(
          '[razorpay] VITE_RAZORPAY_KEY_ID does not match backend order keyId; using backend keyId so checkout matches order_id.'
        );
      }

      // Always prefer the backend key paired with the newly created order_id.
      const publicKey = backendKey || envKey;

      if (!orderData?.orderId || !publicKey) {
        throw new Error('Payment order configuration is incomplete.');
      }

      if (!publicKey.startsWith('rzp_test_')) {
        throw new Error('Only Razorpay Test Mode keys (rzp_test_*) are permitted right now.');
      }

      const options = {
        key: publicKey,
        amount: orderData.amount,
        currency: orderData.currency,
        name: 'FlowPilot',
        description: `${plan.name} plan (${billingCycle}) — Test Mode`,
        order_id: orderData.orderId,
        prefill: {
          name: user?.name || '',
          email: user?.email || '',
        },
        theme: { color: '#16a34a' },
        handler: async (razorpayResponse) => {
          try {
            const verifyRes = await paymentService.verifyPayment({
              razorpay_order_id: razorpayResponse.razorpay_order_id,
              razorpay_payment_id: razorpayResponse.razorpay_payment_id,
              razorpay_signature: razorpayResponse.razorpay_signature,
            });
            const msg = verifyRes?.data?.alreadyProcessed
              ? 'Payment was already verified and applied.'
              : `${plan.name} (${billingCycle}) subscription activated.`;
            setPaymentFeedback({ tone: 'success', title: 'Payment verified', message: msg });
            toast.success(msg);
            await Promise.allSettled([
              load({ silent: true, notify: false }),
              refreshUser({ silent: true }),
            ]);
          } catch (verifyErr) {
            console.error('[razorpay] Payment verification failed:', verifyErr);
            const msg = getApiErrorMessage(
              verifyErr,
              'Payment verification failed. Your subscription was not changed.'
            );
            setPaymentFeedback({ tone: 'error', title: 'Verification failed', message: msg });
            toast.error(msg);
            await load({ silent: true, notify: false });
          } finally {
            setProcessingPlan(null);
          }
        },
        modal: {
          ondismiss: async () => {
            try {
              await paymentService.cancelPayment({
                razorpay_order_id: orderData.orderId,
                status: 'cancelled',
                reason: 'Checkout closed by user',
              });
            } catch (cancelErr) {
              console.warn('[razorpay] Unable to record checkout cancellation:', cancelErr);
            }
            setPaymentFeedback({
              tone: 'warning',
              title: 'Payment cancelled',
              message: 'Checkout was closed before payment completed. No charges were confirmed.',
            });
            setProcessingPlan(null);
            load({ silent: true, notify: false });
          },
        },
      };

      const razorpay = new window.Razorpay(options);
      razorpay.on('payment.failed', async (failEvent) => {
        const errInfo = failEvent?.error || {};
        try {
          await paymentService.cancelPayment({
            razorpay_order_id: orderData.orderId,
            status: 'failed',
            code: errInfo.code || 'PAYMENT_FAILED',
            reason: errInfo.description || 'Payment failed',
          });
        } catch (failErr) {
          console.warn('[razorpay] Unable to record failed payment:', failErr);
        }
        const msg = errInfo.description || 'Payment failed. Please try another test payment method.';
        setPaymentFeedback({ tone: 'error', title: 'Payment failed', message: msg });
        toast.error(msg);
        // Keep modal retryable; do not trigger a premature refresh toast while modal stays open.
      });

      razorpay.open();
    } catch (err) {
      console.error('[razorpay] Checkout failed to start:', err);
      const msg = getApiErrorMessage(err, 'Unable to start checkout.');
      setPaymentFeedback({ tone: 'error', title: 'Could not start payment', message: msg });
      toast.error(msg);
      setProcessingPlan(null);
    }
  };

  const handleMockOutcome = async (outcome) => {
    if (!mockOrder?.orderId || mockActionBusy) return;
    setMockActionBusy(outcome);

    try {
      const payload = { orderId: mockOrder.orderId, outcome };
      if (outcome === 'failed') {
        payload.code = 'SIMULATED_FAILURE';
        payload.reason = 'Simulated payment failure in Test Mode';
      } else if (outcome === 'cancelled') {
        payload.reason = 'Simulated checkout cancelled by user';
      }

      const res = await paymentService.mockConfirmPayment(payload);

      if (outcome === 'success') {
        const msg = res?.data?.alreadyProcessed
          ? 'Payment was already verified and applied.'
          : `${mockOrder.planName} (${mockOrder.billingCycle}) subscription activated (Simulated Test Mode).`;
        setPaymentFeedback({ tone: 'success', title: 'Payment verified (Simulated)', message: msg });
        toast.success(msg);
        await Promise.allSettled([
          load({ silent: true, notify: false }),
          refreshUser({ silent: true }),
        ]);
      } else if (outcome === 'failed') {
        const msg = 'Simulated payment failure recorded. Your subscription was not changed.';
        setPaymentFeedback({ tone: 'error', title: 'Payment failed (Simulated)', message: msg });
        toast.error(msg);
        await load({ silent: true, notify: false });
      } else {
        setPaymentFeedback({
          tone: 'warning',
          title: 'Payment cancelled',
          message: 'Simulated checkout was cancelled. No changes were applied to your plan.',
        });
        await load({ silent: true, notify: false });
      }

      setMockOrder(null);
      setProcessingPlan(null);
    } catch (err) {
      console.error('[mock-billing] Failed to process simulated payment:', err);
      const msg = getApiErrorMessage(err, 'Unable to complete simulated checkout.');
      setPaymentFeedback({ tone: 'error', title: 'Simulated payment error', message: msg });
      toast.error(msg);
    } finally {
      setMockActionBusy(null);
    }
  };

  const currentPlanId = subscription?.effectivePlan || subscription?.plan;

  const handleSelectPlan = (plan) => {
    if (!plan || plan.id === 'free' || processingPlan) return;
    const currentRank = PLAN_RANK[currentPlanId] ?? 0;
    const targetRank = PLAN_RANK[plan.id] ?? 0;
    const exceedsLimit =
      typeof plan.maxWebsites === 'number' &&
      typeof websiteCount === 'number' &&
      websiteCount > plan.maxWebsites;

    if (targetRank < currentRank && exceedsLimit) {
      setDowngradeConfirmPlan(plan);
      return;
    }

    setDowngradeConfirmPlan(null);
    handleCheckout(plan);
  };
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
        description="Your current plan, limits, usage, and Razorpay Test Mode billing."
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

      {paymentFeedback ? (
        <Alert tone={paymentFeedback.tone} title={paymentFeedback.title}>
          {paymentFeedback.message}
        </Alert>
      ) : null}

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
                      unlimited={limits.maxWebsites === null}
                      icon={Globe}
                      helper={
                        limits.maxWebsites === null
                          ? `Unlimited websites on the ${currentPlanName} plan.`
                          : typeof limits.maxWebsites === 'number'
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
                    <DetailBlock
                      label="Website limit"
                      value={limits.maxWebsites === null ? 'Unlimited' : (limits.maxWebsites ?? '—')}
                    />
                    <DetailBlock label="Websites used" value={websiteCount ?? '—'} />
                    <DetailBlock
                      label="Shortest audit schedule"
                      value={formatScheduleLabel(limits.shortestScheduleMinutes)}
                    />
                    <DetailBlock
                      label="AI suggestions"
                      value={limits.aiSuggestions ? 'Included' : 'Not included (report only)'}
                    />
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
              description="Initial Razorpay Test Mode pricing (INR). Subscriptions activate only after backend signature verification."
              action={
                <div
                  className="inline-flex rounded-md border border-gray-200 bg-gray-50 p-0.5"
                  role="group"
                  aria-label="Billing cycle"
                >
                  {['monthly', 'yearly'].map((cycle) => {
                    const active = billingCycle === cycle;
                    return (
                      <button
                        key={cycle}
                        type="button"
                        onClick={() => setBillingCycle(cycle)}
                        disabled={Boolean(processingPlan)}
                        className={`rounded px-3 py-1 text-xs font-medium capitalize transition-colors ${
                          active
                            ? 'bg-white text-gray-900 shadow-xs ring-1 ring-gray-200'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        {cycle}
                      </button>
                    );
                  })}
                </div>
              }
            />
            <CardContent className="space-y-4">
              {downgradeConfirmPlan ? (
                <Alert
                  tone="warning"
                  title={`Downgrade warning: ${downgradeConfirmPlan.name} allows ${downgradeConfirmPlan.maxWebsites} website${downgradeConfirmPlan.maxWebsites === 1 ? '' : 's'}`}
                  action={
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setDowngradeConfirmPlan(null)}
                        disabled={Boolean(processingPlan)}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        loading={processingPlan === downgradeConfirmPlan.id}
                        onClick={() => {
                          const target = downgradeConfirmPlan;
                          setDowngradeConfirmPlan(null);
                          handleCheckout(target);
                        }}
                      >
                        Confirm &amp; continue
                      </Button>
                    </div>
                  }
                >
                  You currently have {websiteCount} websites. Moving to {downgradeConfirmPlan.name} will keep your oldest {downgradeConfirmPlan.maxWebsites} active and pause the remaining {websiteCount - downgradeConfirmPlan.maxWebsites} website{websiteCount - downgradeConfirmPlan.maxWebsites === 1 ? '' : 's'}. All schedules will be clamped to {formatScheduleLabel(downgradeConfirmPlan.shortestScheduleMinutes)}.
                </Alert>
              ) : null}

              {plans.length === 0 ? (
                <p className="text-sm text-gray-500">No plans available.</p>
              ) : (
                <div className="grid gap-4 md:grid-cols-3">
                  {plans.map((plan) => {
                    const isCurrent = plan.id === currentPlanId;
                    const isPaid = plan.id !== 'free';
                    const isDowngrade = (PLAN_RANK[plan.id] ?? 0) < (PLAN_RANK[currentPlanId] ?? 0);
                    const amountPaise = plan.pricing?.[billingCycle];
                    const isBusy = processingPlan === plan.id;
                    const entitlements = getPlanEntitlements(plan);

                    return (
                      <div
                        key={plan.id}
                        className={`relative flex flex-col justify-between rounded-md border p-5 ${
                          isCurrent ? 'border-brand-600 bg-brand-50/40' : 'border-gray-200 bg-white'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-base font-semibold text-gray-900">{plan.name}</h3>
                              <p className="mt-0.5 text-xs capitalize text-gray-500">{plan.id} plan</p>
                            </div>
                            {isCurrent ? <StatusBadge tone="green" label="Current" /> : null}
                          </div>

                          <p className="mt-4 text-2xl font-semibold tracking-tight text-gray-900">
                            {formatInrFromPaise(amountPaise)}
                            {isPaid ? (
                              <span className="ml-1 text-xs font-normal text-gray-500">
                                / {billingCycle === 'yearly' ? 'year' : 'month'}
                              </span>
                            ) : null}
                          </p>

                          <ul className="mt-5 space-y-2.5 text-sm text-gray-700">
                            {entitlements.map((item) => (
                              <li key={item} className="flex items-start gap-2">
                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                                <span>{item}</span>
                              </li>
                            ))}
                            <li className="flex items-start gap-2">
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
                              <span>
                                <span className="font-medium text-gray-900">{plan.monthlyAudits}</span> manual/monthly audits
                              </span>
                            </li>
                          </ul>
                        </div>

                        <div className="mt-5 border-t border-gray-100 pt-4">
                          {isPaid ? (
                            <Button
                              variant={isCurrent || isDowngrade ? 'secondary' : 'primary'}
                              className="w-full"
                              icon={CreditCard}
                              loading={isBusy}
                              disabled={Boolean(processingPlan)}
                              onClick={() => handleSelectPlan(plan)}
                            >
                              {isBusy
                                ? 'Processing...'
                                : isCurrent
                                  ? `Extend ${plan.name} (Test Mode)`
                                  : isDowngrade
                                    ? `Switch to ${plan.name} (Test Mode)`
                                    : `Upgrade to ${plan.name} (Test Mode)`}
                            </Button>
                          ) : (
                            <p className="text-xs font-medium text-gray-500">
                              {isCurrent
                                ? 'This is your current plan.'
                                : 'If your paid plan expires, you revert to Free: oldest 1 website stays active, excess sites pause, and schedules clamp to Daily.'}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader
              title="Payment history"
              description="Orders and verified transactions for your account (Razorpay Test Mode)."
            />
            {paymentsError ? (
              <CardContent>
                <ErrorState
                  title="Could not load payment history"
                  message={paymentsError}
                  onRetry={() => load({ silent: true })}
                  retryLabel="Retry"
                />
              </CardContent>
            ) : payments.length === 0 ? (
              <CardContent>
                <p className="text-sm text-gray-500">No payments recorded yet.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                        Plan
                      </th>
                      <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                        Amount
                      </th>
                      <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                        Status
                      </th>
                      <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                        Order / Payment ID
                      </th>
                      <th scope="col" className="px-5 py-3 text-left text-xs font-medium text-gray-500">
                        Date
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {payments.map((entry) => (
                      <tr key={entry.id} className="hover:bg-gray-50/70">
                        <td className="px-5 py-3.5 text-sm font-medium capitalize text-gray-900">
                          {entry.plan} ({entry.billingCycle})
                        </td>
                        <td className="px-5 py-3.5 text-sm tabular-nums text-gray-700">
                          {formatInrFromPaise(entry.amount)}
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <StatusBadge value={entry.status} tone={toneForPaymentStatus(entry.status)} />
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-gray-500">
                          <p>{entry.orderId}</p>
                          {entry.paymentId ? <p className="text-gray-400">{entry.paymentId}</p> : null}
                        </td>
                        <td className="px-5 py-3.5 whitespace-nowrap text-xs text-gray-600">
                          {formatDate(entry.paidAt || entry.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
      <Modal
        title="Test Mode Checkout (Simulated)"
        description="Complete, fail, or cancel this simulated payment order."
        isOpen={Boolean(mockOrder)}
        onClose={mockActionBusy ? () => {} : () => handleMockOutcome('cancelled')}
        maxWidth="max-w-md"
      >
        {mockOrder ? (
          <div className="space-y-4">
            <div className="rounded-md border border-gray-200 bg-gray-50 p-4">
              <dl className="space-y-2 text-sm">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-gray-500">Plan</dt>
                  <dd className="font-semibold text-gray-900">{mockOrder.planName}</dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-gray-500">Billing cycle</dt>
                  <dd className="font-medium capitalize text-gray-900">{mockOrder.billingCycle}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 border-t border-gray-200 pt-2">
                  <dt className="text-gray-500">Amount</dt>
                  <dd className="text-lg font-semibold tabular-nums text-gray-900">
                    {formatInrFromPaise(mockOrder.amount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-xs text-gray-500">Order ID</dt>
                  <dd className="truncate font-mono text-xs text-gray-600">{mockOrder.orderId}</dd>
                </div>
              </dl>
            </div>

            <Alert tone="info">
              Simulated billing provider active for this demo. No real card or money is used.
            </Alert>

            <div className="flex flex-col gap-2 pt-1">
              <Button
                className="w-full"
                icon={CreditCard}
                loading={mockActionBusy === 'success'}
                disabled={Boolean(mockActionBusy)}
                onClick={() => handleMockOutcome('success')}
              >
                Pay (Test Mode)
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="secondary"
                  loading={mockActionBusy === 'failed'}
                  disabled={Boolean(mockActionBusy)}
                  onClick={() => handleMockOutcome('failed')}
                >
                  Simulate Failure
                </Button>
                <Button
                  variant="secondary"
                  loading={mockActionBusy === 'cancelled'}
                  disabled={Boolean(mockActionBusy)}
                  onClick={() => handleMockOutcome('cancelled')}
                >
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
