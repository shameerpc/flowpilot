import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Mail } from 'lucide-react';
import { authService } from '../../services/authService';
import { getApiErrorMessage } from '../../utils/format';
import AuthLayout from '../../components/ui/AuthLayout';
import Input from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Alert from '../../components/ui/Alert';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [submittedEmail, setSubmittedEmail] = useState(null);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanEmail) {
      setFormError('Email address is required.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      await authService.forgotPassword(cleanEmail);
      setSubmittedEmail(cleanEmail);
    } catch (error) {
      // Show real transport/rate-limit errors; backend returns a generic success for unknown emails.
      setFormError(getApiErrorMessage(error, 'Unable to send a reset link. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (submittedEmail) {
    return (
      <AuthLayout
        title="Check your email"
        description="If an account exists for that address, a password reset link has been sent."
        footer={
          <Link to="/login" className="inline-flex items-center gap-1.5 font-medium text-brand-700 hover:text-brand-800">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to sign in
          </Link>
        }
      >
        <div className="space-y-4">
          <Alert tone="success" title="Reset link requested">
            We sent instructions to <span className="font-medium">{submittedEmail}</span> if that email is registered.
            The link expires in 15 minutes.
          </Alert>
          <p className="text-sm text-gray-500">
            Didn&apos;t receive it? Check your spam folder, or request another link.
          </p>
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              setSubmittedEmail(null);
              setFormError(null);
            }}
          >
            Send another link
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Reset your password"
      description="Enter the email address for your account and we’ll send a reset link."
      footer={
        <Link to="/login" className="inline-flex items-center gap-1.5 font-medium text-brand-700 hover:text-brand-800">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to sign in
        </Link>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        {formError ? <Alert tone="error">{formError}</Alert> : null}

        <Input
          id="email"
          name="email"
          type="email"
          label="Email address"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setFormError(null);
          }}
          placeholder="you@example.com"
          disabled={isSubmitting}
          maxLength={255}
        />

        <div className="pt-2">
          <Button type="submit" loading={isSubmitting} icon={Mail} className="w-full">
            {isSubmitting ? 'Sending link...' : 'Send reset link'}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
