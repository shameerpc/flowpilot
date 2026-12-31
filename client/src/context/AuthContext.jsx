import { useCallback, useEffect, useMemo, useState } from 'react';
import { authService } from '../services/authService';
import { setUnauthorizedHandler } from '../services/api';
import { AuthContext } from './useAuth';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isBootstrapping, setIsBootstrapping] = useState(true);

  const clearSession = useCallback(() => {
    setUser(null);
  }, []);

  const refreshUser = useCallback(async ({ silent = false } = {}) => {
    try {
      const response = await authService.getMe();
      const nextUser = response?.data?.user ?? null;
      setUser(nextUser);
      return nextUser;
    } catch (error) {
      // Only clear an existing session on explicit auth rejection, not on
      // transient network/server errors while the user is already authenticated.
      if (error?.status === 401 || error?.status === 403) {
        setUser(null);
        return null;
      }
      if (silent) return null;
      throw error;
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      try {
        await refreshUser({ silent: true });
      } catch {
        // Ensure bootstrap always completes even on unexpected errors.
      } finally {
        if (mounted) setIsBootstrapping(false);
      }
    };

    bootstrap();

    return () => {
      mounted = false;
    };
  }, [refreshUser]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      // Only clear local session state. Avoid forced redirects on public pages;
      // route guards decide what requires authentication.
      clearSession();
    });

    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  const login = useCallback(async (credentials) => {
    const response = await authService.login(credentials);
    const nextUser = response?.data?.user ?? null;
    setUser(nextUser);
    return nextUser;
  }, []);

  const register = useCallback(async (payload) => {
    const response = await authService.register(payload);
    return response;
  }, []);

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } catch {
      // Local session is cleared regardless of server/network logout errors.
    } finally {
      clearSession();
    }
  }, [clearSession]);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isBootstrapping,
      refreshUser,
      login,
      register,
      logout,
      clearSession,
    }),
    [user, isBootstrapping, refreshUser, login, register, logout, clearSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
