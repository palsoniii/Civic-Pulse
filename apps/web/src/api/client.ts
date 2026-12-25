import axios from 'axios';
import { useAuthStore, type AuthUser } from '@/stores/auth.store';

// Same origin: nginx (or vite, in development) passes /api on, so one build works everywhere
const baseURL = '/api/v1';

const apiClient = axios.create({
  baseURL,
  withCredentials: true, // required — sends refresh token cookie
});

// ── Request interceptor: inject access token ──────────────────────────────
apiClient.interceptors.request.use((config) => {
  const token = useAuthStore.getState().accessToken;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ── Session refresh ───────────────────────────────────────────────────────
interface Session {
  accessToken: string;
  user: AuthUser;
}

let refreshing: Promise<Session> | null = null;

/** Uses the refresh cookie. Callers in this tab share one request; other tabs wait their turn. */
function refreshSession(): Promise<Session> {
  const send = async () =>
    (
      await axios.post<Session>(`${baseURL}/users/refresh`, {}, {
        withCredentials: true,
        // keepalive: if the page is closed or reloaded meanwhile, the browser still stores the new cookie
        adapter: 'fetch',
        fetchOptions: { keepalive: true },
      })
    ).data;

  const request = async () => {
    try {
      return await send();
    } catch (error) {
      // Another page load just used this token; its new cookie is about to arrive
      if (!axios.isAxiosError(error) || error.response?.data?.code !== 'TOKEN_ROTATED') throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return send();
    }
  };

  refreshing ??= (async () =>
    // Each refresh token works once, so two tabs must not send the same one.
    // Browsers only offer locks on https and localhost.
    typeof navigator !== 'undefined' && 'locks' in navigator
      ? await navigator.locks.request('civic-refresh', request)
      : await request()
  )().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Call once on page load: signs the user back in if they still have a session. */
export async function restoreSession(): Promise<void> {
  window.localStorage.removeItem('civic-auth'); // tokens stored by older versions
  try {
    const { user, accessToken } = await refreshSession();
    if (!useAuthStore.getState().isAuthenticated) useAuthStore.getState().setAuth(user, accessToken);
  } catch {
    useAuthStore.setState({ isRestoring: false });
  }
}

// ── Response interceptor: 401 → refresh → retry once ─────────────────────
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config as typeof error.config & { _retry?: boolean };

    // A 401 from login/register/refresh means bad credentials, not an expired token
    const isAuthRequest = /\/users\/(login|register|refresh)$/.test(originalRequest?.url ?? '');

    if (error.response?.status !== 401 || originalRequest._retry || isAuthRequest) {
      return Promise.reject(error);
    }

    originalRequest._retry = true;
    const askedBy = useAuthStore.getState().user?.id;
    try {
      const { user, accessToken } = await refreshSession();
      useAuthStore.getState().setAuth(user, accessToken);
    } catch (refreshError) {
      // Only a refused refresh ends the session; an outage does not
      if (axios.isAxiosError(refreshError) && refreshError.response?.status === 401) {
        useAuthStore.getState().clearAuth();
        window.location.href = '/login';
      }
      return Promise.reject(refreshError);
    }
    // Someone else signed in from another tab: this request was not theirs
    if (askedBy && askedBy !== useAuthStore.getState().user?.id) return Promise.reject(error);
    return apiClient(originalRequest);
  }
);

export default apiClient;
