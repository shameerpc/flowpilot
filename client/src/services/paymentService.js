import api from './api';

const RAZORPAY_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
let razorpayScriptPromise = null;

export const loadRazorpayCheckoutScript = () => {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise((resolve) => {
    const existing = document.querySelector(`script[src="${RAZORPAY_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(true), { once: true });
      existing.addEventListener('error', () => {
        razorpayScriptPromise = null;
        resolve(false);
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      razorpayScriptPromise = null;
      resolve(false);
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
