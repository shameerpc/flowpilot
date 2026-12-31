import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

const TONES = {
  error: {
    box: 'border-red-200 bg-red-50 text-red-800',
    icon: AlertCircle,
    iconColor: 'text-[#DC2626]',
  },
  warning: {
    box: 'border-amber-200 bg-amber-50 text-amber-900',
    icon: AlertTriangle,
    iconColor: 'text-amber-600',
  },
  success: {
    box: 'border-green-200 bg-brand-50 text-green-900',
    icon: CheckCircle2,
    iconColor: 'text-brand-600',
  },
  info: {
    box: 'border-gray-200 bg-gray-50 text-gray-700',
    icon: Info,
    iconColor: 'text-gray-500',
  },
};

export default function Alert({ tone = 'error', title, action, children, className = '', role }) {
  const config = TONES[tone] || TONES.error;
  const Icon = config.icon;

  return (
    <div
      role={role || (tone === 'error' ? 'alert' : 'status')}
      className={`flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-sm ${config.box} ${className}`}
    >
      {Icon ? (
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${config.iconColor}`} aria-hidden="true" />
      ) : null}
      <div className="min-w-0 flex-1">
        {title ? <p className="font-medium">{title}</p> : null}
        {children ? <div className={title ? 'mt-0.5 text-xs leading-relaxed' : ''}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
