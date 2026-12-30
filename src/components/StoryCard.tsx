import { Check, Download, Eye, Film, Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import type { StoryItem } from '../shared/types.ts';
import { formatBytes, formatDateShort, formatDuration } from '../lib/format.ts';

interface StoryCardProps {
  story: StoryItem;
  selected: boolean;
  downloading: boolean;
  itemNoun?: string;
  onToggleSelect: (token: string) => void;
  onPreview: (story: StoryItem) => void;
  onDownload: (story: StoryItem) => void;
}

export function StoryCard({
  story,
  selected,
  downloading,
  itemNoun = 'story',
  onToggleSelect,
  onPreview,
  onDownload,
}: StoryCardProps) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const durationLabel = story.type === 'video' ? formatDuration(story.durationSec) : '';
  const statusLabel =
    [
      story.isActive ? 'Today' : '',
      story.isPinned ? 'Pinned' : '',
      !story.isActive && !story.isPinned && story.isArchived ? 'Archived' : '',
    ]
      .filter(Boolean)
      .join(' · ') || (itemNoun !== 'story' ? 'Channel post' : 'Available');

  return (
    <article
      className={`group bg-[#FFFFFF] rounded-xl overflow-hidden border transition-colors ${
        selected
          ? 'border-[#0077B6] ring-1 ring-[#0077B6]'
          : 'border-[#E4E7EC] hover:border-[#CBD5E1]'
      }`}
    >
      <div className="relative aspect-[9/14] bg-[#0F172A]/5 overflow-hidden">
        <button
          type="button"
          onClick={() => onPreview(story)}
          aria-label={`Preview story #${story.id}`}
          className="block w-full h-full cursor-pointer text-left"
        >
          {story.hasThumb && !thumbFailed ? (
            <img
              src={`/api/media/thumb/${story.token}`}
              alt={story.caption || `Telegram story #${story.id} by @${story.username}`}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setThumbFailed(true)}
              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-[#E2E8F0] to-[#CBD5E1] text-[#475569]">
              {story.type === 'video' ? (
                <Film className="w-8 h-8" />
              ) : (
                <ImageIcon className="w-8 h-8" />
              )}
              <span className="text-xs font-mono tabular-nums">#{story.id}</span>
            </div>
          )}

          {/* Measured bottom contrast scrim for readable media duration */}
          <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 via-black/30 to-transparent pointer-events-none" />
          <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between text-xs font-medium text-white pointer-events-none">
            <span className="flex items-center gap-1.5">
              {story.type === 'video' ? (
                <Film className="w-3.5 h-3.5" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5" />
              )}
              {story.type === 'video' ? 'Video' : 'Photo'}
            </span>
            {durationLabel ? (
              <span className="font-mono tabular-nums">{durationLabel}</span>
            ) : null}
          </div>
        </button>

        {/* Selection checkbox */}
        <button
          type="button"
          onClick={() => onToggleSelect(story.token)}
          aria-label={selected ? `Deselect story #${story.id}` : `Select story #${story.id}`}
          aria-pressed={selected}
          className={`absolute top-2.5 left-2.5 w-7 h-7 rounded-md flex items-center justify-center border transition-colors cursor-pointer ${
            selected
              ? 'bg-[#0077B6] border-[#0077B6] text-white'
              : 'bg-black/40 border-white/70 text-transparent hover:bg-black/60'
          }`}
        >
          <Check className="w-4 h-4 stroke-[2.5]" />
        </button>

        {/* Quick hover preview button */}
        <button
          type="button"
          onClick={() => onPreview(story)}
          aria-label={`Open preview for story #${story.id}`}
          className="absolute top-2.5 right-2.5 w-7 h-7 rounded-md bg-black/40 hover:bg-black/65 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-3">
        <div className="flex items-center justify-between gap-2 text-xs text-[#64748B]">
          <span className="tabular-nums truncate">{formatDateShort(story.postedAt)}</span>
          <span className="font-mono tabular-nums shrink-0">{formatBytes(story.sizeBytes)}</span>
        </div>

        <p className="text-xs text-[#475569] mt-1 truncate" title={story.caption || statusLabel}>
          {story.caption || statusLabel}
        </p>

        <div className="mt-2.5 pt-2.5 border-t border-[#E4E7EC] flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
            #{story.id}
          </span>
          <button
            type="button"
            disabled={downloading}
            onClick={() => onDownload(story)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0077B6] hover:text-[#005F92] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            {downloading ? 'Saving…' : 'Download'}
          </button>
        </div>
      </div>
    </article>
  );
}
