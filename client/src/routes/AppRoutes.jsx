import { Link, Navigate, Route, Routes } from 'react-router-dom';
import DashboardLayout from '../layouts/DashboardLayout';
import RoleRoute from './RoleRoute';
import ProtectedRoute from './ProtectedRoute';
import PublicOnlyRoute from './PublicOnlyRoute';
import LoginPage from '../pages/auth/LoginPage';
import RegisterPage from '../pages/auth/RegisterPage';
import ForgotPasswordPage from '../pages/auth/ForgotPasswordPage';
import ResetPasswordPage from '../pages/auth/ResetPasswordPage';
import DashboardPage from '../pages/dashboard/DashboardPage';
import WebsitesPage from '../pages/websites/WebsitesPage';
import WebsiteDetailPage from '../pages/websites/WebsiteDetailPage';
import SubscriptionPage from '../pages/subscription/SubscriptionPage';
import ProfilePage from '../pages/profile/ProfilePage';
import AuditLogsPage from '../pages/audit-logs/AuditLogsPage';
import AdminDashboardPage from '../pages/admin/AdminDashboardPage';
import ErrorState from '../components/common/ErrorState';
import Logo from '../components/ui/Logo';

function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col bg-gray-50 px-4 py-8">
      <div className="mx-auto w-full max-w-5xl">
        <Link to="/" className="inline-flex" aria-label="FlowPilot home">
          <Logo size="sm" />
        </Link>
      </div>
      <div className="mx-auto flex w-full max-w-lg flex-1 items-center justify-center py-12">
        <div className="w-full">
          <ErrorState
            title="Page not found"
            message="The page you requested doesn't exist or has been moved."
            tone="neutral"
          />
          <div className="mt-4">
            <Link
              to="/dashboard"
              className="inline-flex h-9 items-center justify-center rounded-md bg-brand-600 px-3.5 text-sm font-medium text-white transition-colors hover:bg-brand-700"
            >
              Go to dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />

      <Route
        path="/login"
        element={
          <PublicOnlyRoute>
            <LoginPage />
          </PublicOnlyRoute>
        }
      />
      <Route
        path="/register"
        element={
          <PublicOnlyRoute>
            <RegisterPage />
          </PublicOnlyRoute>
        }
      />
      <Route
        path="/forgot-password"
        element={
          <PublicOnlyRoute>
            <ForgotPasswordPage />
          </PublicOnlyRoute>
        }
      />
      <Route
        path="/reset-password/:token"
        element={
          <PublicOnlyRoute>
            <ResetPasswordPage />
          </PublicOnlyRoute>
        }
      />

      <Route element={<ProtectedRoute />}>
        <Route element={<DashboardLayout />}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/websites" element={<WebsitesPage />} />
          <Route path="/websites/:id" element={<WebsiteDetailPage />} />
          <Route path="/subscription" element={<SubscriptionPage />} />
          <Route path="/audit-logs" element={<AuditLogsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route element={<RoleRoute allowedRoles={['admin']} />}>
            <Route path="/admin" element={<AdminDashboardPage />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
