import { Check, Download, Eye, Film, Image as ImageIcon } from 'lucide-react';
import type { StoryItem } from '../shared/types.ts';
import { formatBytes, formatDateTime, formatDuration } from '../lib/format.ts';

interface StoryTableProps {
  stories: StoryItem[];
  selectedTokens: Set<string>;
  downloadingToken: string | null;
  itemNoun?: string;
  onToggleSelect: (token: string) => void;
  onToggleAllVisible: () => void;
  onPreview: (story: StoryItem) => void;
  onDownload: (story: StoryItem) => void;
}

export function StoryTable({
  stories,
  selectedTokens,
  downloadingToken,
  itemNoun = 'story',
  onToggleSelect,
  onToggleAllVisible,
  onPreview,
  onDownload,
}: StoryTableProps) {
  const allSelected =
    stories.length > 0 && stories.every((story) => selectedTokens.has(story.token));

  return (
    <div className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[680px]">
          <thead>
            <tr className="border-b border-[#E4E7EC] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
              <th className="w-11 px-4 py-3">
                <button
                  type="button"
                  onClick={onToggleAllVisible}
                  aria-label={allSelected ? 'Deselect all visible stories' : 'Select all visible stories'}
                  aria-pressed={allSelected}
                  className={`w-4 h-4 rounded border flex items-center justify-center transition-colors cursor-pointer ${
                    allSelected
                      ? 'bg-[#0077B6] border-[#0077B6] text-white'
                      : 'bg-white border-[#CBD5E1] text-transparent hover:border-[#0077B6]'
                  }`}
                >
                  <Check className="w-3 h-3 stroke-[3]" />
                </button>
              </th>
              <th className="px-3 py-3">ID</th>
              <th className="px-3 py-3">Posted</th>
              <th className="px-3 py-3">Type</th>
              <th className="px-3 py-3">Availability</th>
              <th className="px-3 py-3">Caption</th>
              <th className="px-3 py-3 text-right">Duration</th>
              <th className="px-3 py-3 text-right">Size</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E4E7EC] text-sm">
            {stories.map((story) => {
              const selected = selectedTokens.has(story.token);
              const isDownloading = downloadingToken === story.token;
              const availability =
                [
                  story.isActive ? 'Today' : '',
                  story.isPinned ? 'Pinned' : '',
                  !story.isActive && !story.isPinned && story.isArchived ? 'Archived' : '',
                ]
                  .filter(Boolean)
                  .join(' / ') || (itemNoun !== 'story' ? 'Earlier post' : 'Available');

              return (
                <tr
                  key={story.token}
                  className={`transition-colors ${
                    selected ? 'bg-[#F0F9FF]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => onToggleSelect(story.token)}
                      aria-label={selected ? `Deselect story #${story.id}` : `Select story #${story.id}`}
                      aria-pressed={selected}
                      className={`w-4 h-4 rounded border flex items-center justify-center transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#0077B6] border-[#0077B6] text-white'
                          : 'bg-white border-[#CBD5E1] text-transparent hover:border-[#0077B6]'
                      }`}
                    >
                      <Check className="w-3 h-3 stroke-[3]" />
                    </button>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-[#475569] whitespace-nowrap">
                    #{story.id}
                  </td>
                  <td className="px-3 py-2.5 text-xs tabular-nums text-[#0F172A] whitespace-nowrap">
                    {formatDateTime(story.postedAt)}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-[#475569] whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      {story.type === 'video' ? (
                        <Film className="w-3.5 h-3.5 text-[#64748B]" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5 text-[#64748B]" />
                      )}
                      {story.type === 'video' ? 'Video' : 'Photo'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-[#475569] whitespace-nowrap">
                    {availability}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-[#64748B] max-w-[220px] truncate">
                    {story.caption || '—'}
                  </td>
                  <td className="px-3 py-2.5 text-xs font-mono tabular-nums text-[#475569] text-right whitespace-nowrap">
                    {story.type === 'video' ? formatDuration(story.durationSec) || '—' : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-xs font-mono tabular-nums text-[#0F172A] text-right whitespace-nowrap">
                    {formatBytes(story.sizeBytes)}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => onPreview(story)}
                        aria-label={`Preview story #${story.id}`}
                        className="text-xs font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => onDownload(story)}
                        className="text-xs font-medium text-[#0077B6] hover:text-[#005F92] disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {isDownloading ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
