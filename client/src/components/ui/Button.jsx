import { Loader2 } from 'lucide-react';
import { buttonVariants } from './buttonVariants';

export default function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  icon: Icon,
  type = 'button',
  disabled,
  className = '',
  children,
  ...props
}) {
  const iconSize = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';

  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonVariants({ variant, size, className })}
      {...props}
    >
      {loading ? (
        <Loader2 className={`${iconSize} animate-spin`} aria-hidden="true" />
      ) : Icon ? (
        <Icon className={iconSize} aria-hidden="true" />
      ) : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}
