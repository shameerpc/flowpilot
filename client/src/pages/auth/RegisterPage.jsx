import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/useAuth';
import { getApiErrorMessage } from '../../utils/format';
import AuthLayout from '../../components/ui/AuthLayout';
import Input, { PasswordInput } from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';

export default function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setFormError(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const name = form.name.trim();
    const email = form.email.trim();
    const password = form.password;

    if (!name || !email || !password) {
      setFormError('Name, email, and password are required.');
      return;
    }
    if (name.length < 2) {
      setFormError('Name must be at least 2 characters.');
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
    if (password !== form.confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      await register({ name, email, password });
      toast.success('Account created. Please sign in.');
      navigate('/login', { replace: true, state: { registered: true } });
    } catch (error) {
      setFormError(getApiErrorMessage(error, 'Unable to create account.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      description="Set up your FlowPilot workspace."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:text-brand-800">
            Sign in
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        {formError ? <Alert tone="error">{formError}</Alert> : null}

        <Input
          id="name"
          name="name"
          type="text"
          label="Full name"
          autoComplete="name"
          required
          value={form.name}
          onChange={handleChange}
          placeholder="Your name"
          disabled={isSubmitting}
          maxLength={100}
        />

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
          maxLength={255}
        />

        <PasswordInput
          id="password"
          name="password"
          label="Password"
          autoComplete="new-password"
          required
          value={form.password}
          onChange={handleChange}
          placeholder="Create a password"
          disabled={isSubmitting}
          hint="At least 8 characters. Use a password you don't reuse elsewhere."
          maxLength={72}
        />

        <PasswordInput
          id="confirmPassword"
          name="confirmPassword"
          label="Confirm password"
          autoComplete="new-password"
          required
          value={form.confirmPassword}
          onChange={handleChange}
          placeholder="Re-enter your password"
          disabled={isSubmitting}
          maxLength={72}
        />

        <div className="pt-2">
          <Button type="submit" loading={isSubmitting} icon={UserPlus} className="w-full">
            {isSubmitting ? 'Creating account...' : 'Create account'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
