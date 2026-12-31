import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/useAuth';
import LoadingSpinner from '../components/common/LoadingSpinner';

/**
 * Role-based guard. Pass allowed roles that exist in the backend (e.g. ['admin']).
 * Do not invent roles; backend currently supports 'user' and 'admin'.
 */
export default function RoleRoute({ allowedRoles = [] }) {
  const { user, isAuthenticated, isBootstrapping } = useAuth();

  if (isBootstrapping) {
    return <LoadingSpinner fullScreen label="Checking your session..." />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(user?.role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Outlet />;
}
