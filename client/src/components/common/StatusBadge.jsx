const TONES = {
  green: 'bg-green-50 text-green-800 ring-green-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  red: 'bg-red-50 text-red-800 ring-red-600/20',
  slate: 'bg-gray-100 text-gray-600 ring-gray-500/20',
  dark: 'bg-gray-900 text-white ring-gray-900/10',
};

export default function StatusBadge({ value, tone = 'slate', label, className = '' }) {
  const classNameTone = TONES[tone] || TONES.slate;
  const text =
    label || (value ? String(value).charAt(0).toUpperCase() + String(value).slice(1) : 'Unknown');

  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${classNameTone} ${className}`}
    >
      {text}
    </span>
  );
}
