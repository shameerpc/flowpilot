import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogIn } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/useAuth';
import { getApiErrorMessage } from '../../utils/format';
import AuthLayout from '../../components/ui/AuthLayout';
import Input, { PasswordInput } from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ email: '', password: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const from = location.state?.from?.pathname || '/dashboard';
  const registered = Boolean(location.state?.registered);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setFormError(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const email = form.email.trim();
    const password = form.password;

    if (!email || !password) {
      setFormError('Email and password are required.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      await login({ email, password });
      toast.success('Signed in.');
      navigate(from, { replace: true });
    } catch (error) {
      setFormError(getApiErrorMessage(error, 'Unable to sign in. Check your email and password.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Sign in"
      description="Sign in to manage your websites and audits."
      footer={
        <>
          Don&apos;t have an account?{' '}
          <Link to="/register" className="font-medium text-brand-700 hover:text-brand-800">
            Create one
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        {registered ? (
          <Alert tone="success">Account created. Sign in to continue.</Alert>
        ) : null}
        {formError ? <Alert tone="error">{formError}</Alert> : null}

        <Input
          id="email"
          name="email"
          type="email"
          label="Email address"
          autoComplete="email"
          required
          value={form.email}
          onChange={handleChange}
          placeholder="you@example.com"
          disabled={isSubmitting}
        />

        <PasswordInput
          id="password"
          name="password"
          label="Password"
          autoComplete="current-password"
          required
          value={form.password}
          onChange={handleChange}
          placeholder="Enter your password"
          disabled={isSubmitting}
          labelAction={
            <Link
              to="/forgot-password"
              className="text-xs font-medium text-brand-700 hover:text-brand-800"
            >
              Forgot password?
            </Link>
          }
        />

        <div className="pt-2">
          <Button type="submit" loading={isSubmitting} icon={LogIn} className="w-full">
            {isSubmitting ? 'Signing in...' : 'Sign in'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
