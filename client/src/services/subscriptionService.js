import api from './api';

export const subscriptionService = {
  async getPlans() {
    const { data } = await api.get('/plans');
    return data;
  },

  async getCurrent() {
    const { data } = await api.get('/subscriptions/me');
    return data;
  },
};
