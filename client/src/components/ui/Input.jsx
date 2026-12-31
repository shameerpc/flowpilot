import { useId, useState } from 'react';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';
import { fieldClassName } from './fieldClassName';

export function FieldLabel({ htmlFor, required, children, className = '' }) {
  return (
    <label htmlFor={htmlFor} className={`mb-1.5 block text-[13px] font-medium text-gray-700 ${className}`}>
      {children}
      {required ? (
        <span className="ml-0.5 text-[#DC2626]" aria-hidden="true">
          *
        </span>
      ) : null}
    </label>
  );
}

export function FieldFeedback({ id, error, hint }) {
  if (error) {
    return (
      <p id={id} className="mt-1.5 text-xs text-[#DC2626]" role="alert">
        {error}
      </p>
    );
  }
  if (hint) {
    return (
      <p id={id} className="mt-1.5 text-xs leading-relaxed text-gray-500">
        {hint}
      </p>
    );
  }
  return null;
}

export default function Input({
  label,
  labelAction,
  error,
  hint,
  required,
  id,
  className = '',
  startAdornment,
  endAdornment,
  ...props
}) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const feedbackId = `${inputId}-feedback`;

  return (
    <div className={className}>
      {label ? (
        <div className="flex items-center justify-between gap-3">
          <FieldLabel htmlFor={inputId} required={required}>
            {label}
          </FieldLabel>
          {labelAction ? <div className="-mt-1.5 mb-1.5">{labelAction}</div> : null}
        </div>
      ) : null}
      <div className="relative">
        {startAdornment ? (
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2.5 text-gray-400">
            {startAdornment}
          </div>
        ) : null}
        <input
          id={inputId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? feedbackId : undefined}
          className={fieldClassName({
            error,
            hasStartAdornment: Boolean(startAdornment),
            hasEndAdornment: Boolean(endAdornment),
          })}
          {...props}
        />
        {endAdornment ? (
          <div className="absolute inset-y-0 right-0 flex items-center pr-1.5">{endAdornment}</div>
        ) : null}
      </div>
      <FieldFeedback id={feedbackId} error={error} hint={hint} />
    </div>
  );
}

export function PasswordInput({ label = 'Password', ...props }) {
  const [visible, setVisible] = useState(false);

  return (
    <Input
      label={label}
      type={visible ? 'text' : 'password'}
      endAdornment={
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="rounded p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/30"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      }
      {...props}
    />
  );
}

export function Select({
  label,
  error,
  hint,
  required,
  id,
  className = '',
  children,
  ...props
}) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const feedbackId = `${inputId}-feedback`;

  return (
    <div className={className}>
      {label ? (
        <FieldLabel htmlFor={inputId} required={required}>
          {label}
        </FieldLabel>
      ) : null}
      <div className="relative">
        <select
          id={inputId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? feedbackId : undefined}
          className={`${fieldClassName({ error })} appearance-none pr-9`}
          {...props}
        >
          {children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
          aria-hidden="true"
        />
      </div>
      <FieldFeedback id={feedbackId} error={error} hint={hint} />
    </div>
  );
}
