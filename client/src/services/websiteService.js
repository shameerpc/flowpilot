import api from './api';

export const websiteService = {
  async list() {
    const { data } = await api.get('/websites');
    return data;
  },

  async getById(id) {
    const { data } = await api.get(`/websites/${encodeURIComponent(id)}`);
    return data;
  },

  async create(payload) {
    const { data } = await api.post('/websites', payload);
    return data;
  },

  async update(id, payload) {
    const { data } = await api.patch(`/websites/${encodeURIComponent(id)}`, payload);
    return data;
  },

  async remove(id) {
    const { data } = await api.delete(`/websites/${encodeURIComponent(id)}`);
    return data;
  },
};
