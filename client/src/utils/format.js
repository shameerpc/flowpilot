export function getApiErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  return (
    error?.data?.message ||
    error?.response?.data?.message ||
    (typeof error?.message === 'string' && error.message ? error.message : null) ||
    fallback
  );
}

export function getApiErrorCode(error) {
  return error?.data?.code || error?.response?.data?.code || error?.code || null;
}

export function getApiErrorDetails(error) {
  return error?.data?.errors || error?.response?.data?.errors || null;
}

export function getApiFieldErrors(error) {
  const details = getApiErrorDetails(error);
  if (!Array.isArray(details)) return {};
  return details.reduce((acc, item) => {
    if (item?.field && item?.message && !acc[item.field]) {
      acc[item.field] = item.message;
    }
    return acc;
  }, {});
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

export function formatDateShort(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateShortUTC(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
