import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';
import { useEffect } from 'react';
import type { StoryItem } from '../shared/types.ts';
import { formatBytes, formatCompactNumber, formatDateTime, formatDuration } from '../lib/format.ts';

interface StoryLightboxProps {
  story: StoryItem;
  hasPrev: boolean;
  hasNext: boolean;
  downloading: boolean;
  downloadPercent: number | null;
  itemLabel?: string;
  externalLinkLabel?: string;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onDownload: (story: StoryItem) => void;
}

export function StoryLightbox({
  story,
  hasPrev,
  hasNext,
  downloading,
  downloadPercent,
  itemLabel = 'Story',
  externalLinkLabel = 'Open story on Telegram',
  onClose,
  onPrev,
  onNext,
  onDownload,
}: StoryLightboxProps) {
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft' && hasPrev) onPrev();
      if (event.key === 'ArrowRight' && hasNext) onNext();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [hasNext, hasPrev, onClose, onNext, onPrev]);

  const mediaUrl = `/api/media/download/${story.token}?inline=1`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Story #${story.id} preview`}
      className="fixed inset-0 z-50 bg-[#0F172A]/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-[#FFFFFF] rounded-xl border border-[#E4E7EC] w-full max-w-[920px] max-h-[90vh] overflow-hidden grid grid-cols-1 md:grid-cols-[1.2fr_1fr]">
        <div className="relative bg-[#0B1220] flex items-center justify-center min-h-[300px] max-h-[60vh] md:max-h-[85vh]">
          {story.type === 'video' ? (
            <video
              key={story.token}
              src={mediaUrl}
              controls
              playsInline
              className="w-full h-full max-h-[60vh] md:max-h-[85vh] object-contain"
            />
          ) : (
            <img
              key={story.token}
              src={mediaUrl}
              alt={story.caption || `Story #${story.id} by @${story.username}`}
              referrerPolicy="no-referrer"
              className="w-full h-full max-h-[60vh] md:max-h-[85vh] object-contain"
            />
          )}

          {hasPrev ? (
            <button
              type="button"
              onClick={onPrev}
              aria-label="Previous story"
              className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          ) : null}

          {hasNext ? (
            <button
              type="button"
              onClick={onNext}
              aria-label="Next story"
              className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          ) : null}
        </div>

        <div className="flex flex-col p-5 sm:p-6 overflow-y-auto">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E4E7EC]">
            <div>
              <h3 className="text-lg font-semibold text-[#0F172A]">
                {itemLabel} #{story.id}
              </h3>
              <p className="text-xs font-mono text-[#64748B] mt-0.5">
                {story.username.startsWith('channel_') || story.username.startsWith('invite_')
                  ? 'Private channel'
                  : `@${story.username}`}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 py-4 space-y-4">
            {story.caption ? (
              <p className="text-sm text-[#0F172A] leading-relaxed whitespace-pre-wrap">
                {story.caption}
              </p>
            ) : (
              <p className="text-sm text-[#64748B]">No caption on this story.</p>
            )}

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs pt-3 border-t border-[#E4E7EC]">
              <div>
                <dt className="text-[#64748B]">Posted</dt>
                <dd className="text-[#0F172A] font-medium tabular-nums mt-0.5">
                  {formatDateTime(story.postedAt)}
                </dd>
              </div>
              <div>
                <dt className="text-[#64748B]">Category</dt>
                <dd className="text-[#0F172A] font-medium mt-0.5">
                  {itemLabel === 'Video'
                    ? story.isActive && story.isPinned
                      ? 'Today & Pinned'
                      : story.isActive
                        ? 'Today (last 24h)'
                        : story.isPinned
                          ? 'Pinned post'
                          : 'Channel post'
                    : story.isActive && story.isPinned
                      ? 'Today & Pinned'
                      : story.isActive
                        ? 'Today (live on story)'
                        : story.isPinned
                          ? 'Pinned on profile'
                          : 'Archived'}
                </dd>
              </div>
              <div>
                <dt className="text-[#64748B]">File size</dt>
                <dd className="text-[#0F172A] font-mono tabular-nums mt-0.5">
                  {formatBytes(story.sizeBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-[#64748B]">Format</dt>
                <dd className="text-[#0F172A] font-mono mt-0.5">
                  {story.type === 'video' ? 'MP4 Video' : 'JPEG Photo'}
                </dd>
              </div>
              {story.durationSec ? (
                <div>
                  <dt className="text-[#64748B]">Duration</dt>
                  <dd className="text-[#0F172A] font-mono tabular-nums mt-0.5">
                    {formatDuration(story.durationSec)}
                  </dd>
                </div>
              ) : null}
              {story.width && story.height ? (
                <div>
                  <dt className="text-[#64748B]">Resolution</dt>
                  <dd className="text-[#0F172A] font-mono tabular-nums mt-0.5">
                    {story.width} × {story.height}
                  </dd>
                </div>
              ) : null}
              {story.views !== null ? (
                <div>
                  <dt className="text-[#64748B]">Views</dt>
                  <dd className="text-[#0F172A] font-mono tabular-nums mt-0.5">
                    {formatCompactNumber(story.views)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="pt-4 border-t border-[#E4E7EC] space-y-2.5">
            {downloading && downloadPercent !== null ? (
              <div className="w-full h-1.5 bg-[#E2E8F0] rounded-full overflow-hidden">
                <div
                  className="h-full w-full bg-[#0077B6] progress-fill"
                  style={{ transform: `scaleX(${downloadPercent / 100})` }}
                />
              </div>
            ) : null}

            <button
              type="button"
              disabled={downloading}
              onClick={() => onDownload(story)}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#0077B6] hover:bg-[#005F92] disabled:opacity-60 rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4" />
              {downloading
                ? downloadPercent !== null
                  ? `Downloading (${Math.round(downloadPercent)}%)…`
                  : 'Downloading…'
                : `Download ${story.type === 'video' ? 'Video' : 'Photo'}`}
            </button>

            <a
              href={story.storyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] border border-[#E4E7EC] hover:border-[#CBD5E1] rounded-lg transition-colors"
            >
              {externalLinkLabel}
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
