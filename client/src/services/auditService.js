import api from './api';

export const enqueueWebsiteAudit = async (websiteId) => {
  const { data } = await api.post(`/websites/${encodeURIComponent(websiteId)}/audits`);
  return data;
};

export const getWebsiteAuditHistory = async (websiteId, params = {}) => {
  const cleanParams = {};
  if (params.page) cleanParams.page = params.page;
  if (params.limit) cleanParams.limit = params.limit;

  const { data } = await api.get(`/websites/${encodeURIComponent(websiteId)}/audits`, {
    params: cleanParams,
  });
  return data;
};

export const getWebsiteAuditDetail = async (websiteId, runId) => {
  const { data } = await api.get(
    `/websites/${encodeURIComponent(websiteId)}/audits/${encodeURIComponent(runId)}`
  );
  return data;
};

export const auditService = {
  enqueueWebsiteAudit,
  getWebsiteAuditHistory,
  getWebsiteAuditDetail,
};
