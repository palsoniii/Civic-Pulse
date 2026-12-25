import { Navigate, Outlet } from 'react-router-dom';
import { FullPageSpinner } from '@/components/ui/Spinner';
import { useAuthStore } from '@/stores/auth.store';

export function ProtectedRoute() {
  const { isAuthenticated, isRestoring } = useAuthStore();

  if (isRestoring) {
    return <FullPageSpinner />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
}
