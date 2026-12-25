import { create } from 'zustand';
import { queryClient } from '@/queryClient';
import type { UserRole } from '@/types';

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  phone?: string;
}

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  /** True until the first page load has checked for an existing session */
  isRestoring: boolean;
  setAuth: (user: AuthUser, token: string) => void;
  clearAuth: () => void;
}

// Each tab holds its own token, so signing out has to reach the others
const tabs = new BroadcastChannel('civic-auth');
export const signOutOtherTabs = (): void => tabs.postMessage('signed-out');

/** Kept in memory only, so injected scripts cannot read a token from storage. */
export const useAuthStore = create<AuthState>()((set, get) => ({
  user: null,
  accessToken: null,
  isAuthenticated: false,
  isRestoring: true,
  setAuth: (user, accessToken) => {
    const previous = get().user;
    if (previous && previous.id !== user.id) queryClient.clear();
    set({ user, accessToken, isAuthenticated: true, isRestoring: false });
  },
  clearAuth: () => {
    queryClient.clear(); // the next user of this tab must not see this user's data
    set({ user: null, accessToken: null, isAuthenticated: false, isRestoring: false });
  },
}));

tabs.onmessage = () => useAuthStore.getState().clearAuth();
