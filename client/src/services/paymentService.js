import api from './api';

const RAZORPAY_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
const RAZORPAY_SCRIPT_TIMEOUT_MS = 10_000;
let razorpayScriptPromise = null;

export const loadRazorpayCheckoutScript = ({ timeoutMs = RAZORPAY_SCRIPT_TIMEOUT_MS } = {}) => {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) razorpayScriptPromise = null;
      resolve(ok);
    };

    const timer = setTimeout(() => {
      console.warn('[razorpay] Checkout script load timed out.');
      finish(false);
    }, timeoutMs);

    const existing = document.querySelector(`script[src="${RAZORPAY_SCRIPT_URL}"]`);
    if (existing) {
      // Remove stale/failed/already-loaded tags where window.Razorpay is still missing.
      if (existing.dataset.loaded === 'true' || existing.dataset.failed === 'true') {
        existing.remove();
      } else {
        existing.addEventListener(
          'load',
          () => {
            existing.dataset.loaded = 'true';
            finish(Boolean(window.Razorpay));
          },
          { once: true }
        );
        existing.addEventListener(
          'error',
          () => {
            existing.dataset.failed = 'true';
            finish(false);
          },
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      finish(Boolean(window.Razorpay));
    };
    script.onerror = () => {
      script.dataset.failed = 'true';
      finish(false);
    };
    document.body.appendChild(script);
  });

  return razorpayScriptPromise;
};

export const paymentService = {
  async createOrder(payload) {
    // Allow headroom above the backend's 15s Razorpay Orders API timeout.
    const { data } = await api.post('/payments/create-order', payload, { timeout: 20000 });
    return data;
  },

  async mockConfirmPayment(payload) {
    const { data } = await api.post('/payments/mock-confirm', payload);
    return data;
  },

  async verifyPayment(payload) {
    const { data } = await api.post('/payments/verify', payload);
    return data;
  },

  async cancelPayment(payload) {
    const { data } = await api.post('/payments/cancel', payload);
    return data;
  },

  async getHistory(params = {}) {
    const { data } = await api.get('/payments/history', { params });
    return data;
  },
};
