export function toneForWebsiteStatus(status) {
  if (status === 'active') return 'green';
  if (status === 'inactive') return 'slate';
  return 'slate';
}

export function toneForVerificationStatus(status) {
  if (status === 'verified') return 'green';
  if (status === 'pending') return 'amber';
  if (status === 'failed') return 'red';
  return 'slate';
}

export function toneForSubscriptionStatus(status, isActive) {
  if (isActive) return 'green';
  if (status === 'cancelled') return 'amber';
  if (status === 'expired') return 'red';
  return 'slate';
}
