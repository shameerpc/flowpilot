import api from './api';

export const auditLogService = {
  async list(params = {}) {
    const cleanParams = {};
    if (params.page) cleanParams.page = params.page;
    if (params.limit) cleanParams.limit = params.limit;
    if (params.action?.trim()) cleanParams.action = params.action.trim();
    if (params.resourceType) cleanParams.resourceType = params.resourceType;
    if (params.status) cleanParams.status = params.status;

    const { data } = await api.get('/audit-logs', { params: cleanParams });
    return data;
  },
};
