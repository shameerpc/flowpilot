import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, KeyRound } from 'lucide-react';
import toast from 'react-hot-toast';
import { authService } from '../../services/authService';
import { getApiErrorCode, getApiErrorMessage } from '../../utils/format';
import AuthLayout from '../../components/ui/AuthLayout';
import { PasswordInput } from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export default function ResetPasswordPage() {
  const { token: rawToken } = useParams();
  const navigate = useNavigate();
  const token = useMemo(() => (rawToken || '').trim(), [rawToken]);

  const [form, setForm] = useState({ password: '', confirmPassword: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [tokenInvalid, setTokenInvalid] = useState(() => !TOKEN_PATTERN.test(token));

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setFormError(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const { password, confirmPassword } = form;

    if (!password || !confirmPassword) {
      setFormError('Password and confirmation are required.');
      return;
    }
    if (password.length < 8) {
      setFormError('Password must be at least 8 characters.');
      return;
    }
    if (password.length > 72) {
      setFormError('Password must not exceed 72 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      await authService.resetPassword(token, password);
      toast.success('Password reset. Please sign in.');
      navigate('/login', { replace: true });
    } catch (error) {
      const code = getApiErrorCode(error);
      if (code === 'INVALID_RESET_TOKEN') {
        setTokenInvalid(true);
      }
      setFormError(
        getApiErrorMessage(error, 'Unable to reset password. The link may be invalid or expired.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (tokenInvalid) {
    return (
      <AuthLayout
        title="Reset link unavailable"
        description="This password reset link is invalid, expired, or has already been used."
        footer={
          <Link to="/login" className="inline-flex items-center gap-1.5 font-medium text-brand-700 hover:text-brand-800">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to sign in
          </Link>
        }
      >
        <div className="space-y-4">
          <Alert tone="warning" title="Link not usable">
            Request a new password reset link to continue.
          </Alert>
          <Link
            to="/forgot-password"
            className="inline-flex h-9 w-full items-center justify-center rounded-md border border-brand-600 bg-brand-600 px-3.5 text-sm font-medium text-white transition-colors hover:bg-brand-700"
          >
            Request a new link
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Set a new password"
      description="Choose a new password for your account."
      footer={
        <Link to="/login" className="inline-flex items-center gap-1.5 font-medium text-brand-700 hover:text-brand-800">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to sign in
        </Link>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        {formError ? <Alert tone="error">{formError}</Alert> : null}

        <PasswordInput
          id="password"
          name="password"
          label="New password"
          autoComplete="new-password"
          required
          value={form.password}
          onChange={handleChange}
          placeholder="Create a new password"
          disabled={isSubmitting}
          hint="At least 8 characters. Use a password you don't reuse elsewhere."
          maxLength={72}
        />

        <PasswordInput
          id="confirmPassword"
          name="confirmPassword"
          label="Confirm new password"
          autoComplete="new-password"
          required
          value={form.confirmPassword}
          onChange={handleChange}
          placeholder="Re-enter your new password"
          disabled={isSubmitting}
          maxLength={72}
        />

        <div className="pt-2">
          <Button type="submit" loading={isSubmitting} icon={KeyRound} className="w-full">
            {isSubmitting ? 'Resetting password...' : 'Reset password'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
