import api from './api';

const stripEmpty = (params = {}) =>
  Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
  );

export const adminService = {
  async getOverview() {
    const { data } = await api.get('/admin/overview');
    return data;
  },

  async getUsers(params = {}) {
    const { data } = await api.get('/admin/users', { params: stripEmpty(params) });
    return data;
  },

  async getUserById(id) {
    const { data } = await api.get(`/admin/users/${encodeURIComponent(id)}`);
    return data;
  },

  async updateUserStatus(id, isActive) {
    const { data } = await api.patch(`/admin/users/${encodeURIComponent(id)}/status`, {
      isActive,
    });
    return data;
  },

  async getWebsites(params = {}) {
    const { data } = await api.get('/admin/websites', { params: stripEmpty(params) });
    return data;
  },

  async getSubscriptions(params = {}) {
    const { data } = await api.get('/admin/subscriptions', { params: stripEmpty(params) });
    return data;
  },

  async getPayments(params = {}) {
    const { data } = await api.get('/admin/payments', { params: stripEmpty(params) });
    return data;
  },

  async getAuditLogs(params = {}) {
    const { data } = await api.get('/admin/audit-logs', { params: stripEmpty(params) });
    return data;
  },

  async getCronStatus() {
    const { data } = await api.get('/admin/cron-status');
    return data;
  },
};
