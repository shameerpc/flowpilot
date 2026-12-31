import axios from 'axios';

// Localhost fallback is development-only; production builds must set VITE_API_URL
// explicitly (including the /api suffix, e.g. https://<api-host>.onrender.com/api).
const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();
const API_BASE_URL = (
  configuredApiUrl ||
  (import.meta.env.DEV ? 'http://localhost:5000/api' : '')
).replace(/\/+$/, '');

if (!API_BASE_URL) {
  throw new Error(
    'VITE_API_URL is not configured. Set VITE_API_URL to your production API base URL (including /api) and rebuild.'
  );
}

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true, // Send/receive HTTP-only auth cookies.
  headers: {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

let refreshPromise = null;
let unauthorizedHandler = null;

export const setUnauthorizedHandler = (handler) => {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
};

const isAuthEndpoint = (url = '') =>
  url.includes('/auth/login') ||
  url.includes('/auth/register') ||
  url.includes('/auth/refresh') ||
  url.includes('/auth/logout') ||
  url.includes('/auth/forgot-password') ||
  url.includes('/auth/reset-password');

const getErrorMessage = (error) => {
  const data = error?.response?.data;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  if (error?.code === 'ECONNABORTED') return 'Request timed out. Please try again.';
  if (error?.message === 'Network Error') return 'Unable to reach the server. Please check your connection.';
  return 'Something went wrong. Please try again.';
};

// Preserve the original AxiosError instance (and its prototype properties like
// config, request, isAxiosError, toJSON) instead of spreading it into a plain
// object, while normalizing the fields consumers rely on.
const normalizeError = (error, fallbackStatus) => {
  const message = getErrorMessage(error);
  const status = error?.response?.status ?? fallbackStatus;
  const data = error?.response?.data;

  if (error && typeof error === 'object') {
    error.message = message;
    error.status = status;
    error.data = data;
    return error;
  }

  return { message, status, data };
};

api.interceptors.request.use(
  (config) => config,
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const { response, config } = error || {};
    const originalRequest = config || {};
    const url = originalRequest.url || '';
    const status = response?.status;

    if (status !== 401) {
      // A disabled account receives 403 ACCOUNT_DISABLED on every authenticated
      // request; clear local session state so guards return the user to login.
      if (status === 403 && response?.data?.code === 'ACCOUNT_DISABLED' && unauthorizedHandler) {
        unauthorizedHandler({
          status,
          message: getErrorMessage(error),
          originalUrl: url,
        });
      }

      return Promise.reject(normalizeError(error, status));
    }

    // Auth endpoints must not trigger refresh/logout loops. All other 401s get one
    // refresh attempt (deduped) and one retry.
    if (isAuthEndpoint(url)) {
      return Promise.reject(normalizeError(error, status));
    }

    // Already retried once and still unauthorized: clear session so route guards
    // redirect instead of leaving a broken authenticated shell.
    if (originalRequest._retry) {
      if (unauthorizedHandler) {
        unauthorizedHandler({
          status: 401,
          message: getErrorMessage(error),
          originalUrl: url,
        });
      }
      return Promise.reject(normalizeError(error, status));
    }

    originalRequest._retry = true;

    try {
      if (!refreshPromise) {
        refreshPromise = api.post('/auth/refresh').finally(() => {
          refreshPromise = null;
        });
      }

      await refreshPromise;
      return api(originalRequest);
    } catch (refreshError) {
      const refreshStatus = refreshError?.response?.status;
      // Only treat the session as dead when the refresh endpoint rejects the
      // credentials (401/403). Keep the user logged in on transient network/5xx errors.
      if ((refreshStatus === 401 || refreshStatus === 403) && unauthorizedHandler) {
        unauthorizedHandler({
          status: refreshStatus,
          message: getErrorMessage(refreshError),
          originalUrl: url,
        });
      }

      return Promise.reject(normalizeError(refreshError, refreshStatus));
    }
  }
);

export default api;
