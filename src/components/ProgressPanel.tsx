import { X } from 'lucide-react';

interface ProgressPanelProps {
  title: string;
  message: string;
  percent: number;
  metaText?: string;
  tone?: 'active' | 'complete' | 'error';
  onCancel?: () => void;
  onDismiss?: () => void;
}

export function ProgressPanel({
  title,
  message,
  percent,
  metaText,
  tone = 'active',
  onCancel,
  onDismiss,
}: ProgressPanelProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const fillColor =
    tone === 'error'
      ? 'bg-[#DC2626]'
      : tone === 'complete'
        ? 'bg-[#16A34A]'
        : 'bg-[#0077B6]';

  const statusTextColor =
    tone === 'error'
      ? 'text-[#DC2626]'
      : tone === 'complete'
        ? 'text-[#15803D]'
        : 'text-[#0F172A]';

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className={`text-sm font-semibold ${statusTextColor}`}>{title}</p>
            {metaText ? (
              <span className="text-xs font-mono tabular-nums text-[#64748B]">
                {metaText}
              </span>
            ) : null}
          </div>
          <p className="text-xs sm:text-sm text-[#475569] mt-0.5 truncate">
            {message}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-sm font-mono font-medium tabular-nums text-[#0F172A]">
            {clamped}%
          </span>
          {onCancel && tone === 'active' ? (
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] border border-[#E4E7EC] hover:border-[#CBD5E1] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Cancel
            </button>
          ) : null}
          {onDismiss && tone !== 'active' ? (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss progress"
              className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="w-full h-2 bg-[#E2E8F0] rounded-full overflow-hidden"
        role="progressbar"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={title}
      >
        <div
          className={`h-full w-full ${fillColor} rounded-full progress-fill`}
          style={{ transform: `scaleX(${clamped / 100})` }}
        />
      </div>
    </div>
  );
}
