import api from './api';

export const aiSuggestionService = {
  async list(websiteId, params = {}) {
    const cleanParams = {};
    if (params.page) cleanParams.page = params.page;
    if (params.limit) cleanParams.limit = params.limit;

    const { data } = await api.get(`/websites/${encodeURIComponent(websiteId)}/suggestions`, {
      params: cleanParams,
    });
    return data;
  },

  async generate(websiteId, payload = { focus: 'all' }) {
    // Allow extra headroom above the backend's default 25s OpenAI timeout.
    const { data } = await api.post(
      `/websites/${encodeURIComponent(websiteId)}/suggestions`,
      payload,
      { timeout: 35000 }
    );
    return data;
  },
};
