import api from './api';
import { CurrentUserProfile, ProfileCard, UserSearchResult } from '@/types/user';

export const userService = {

  async getUsers(params?: { page?: number; limit?: number; search?: string }): Promise<UserSearchResult[]> {
    const res = await api.get('/users', { params });
    if (Array.isArray(res.data)) {
      return res.data;
    }
    return res.data?.data ?? [];
  },

  // Profile card: the fields depend on how I relate to that user
  async getProfileCard(id: string): Promise<ProfileCard> {
    const res = await api.get(`/users/${id}`);
    return res.data;
  },

  async updateProfile(updates: Partial<CurrentUserProfile>): Promise<CurrentUserProfile> {
    const res = await api.patch('/users/profile', updates);
    return res.data;
  },
};
