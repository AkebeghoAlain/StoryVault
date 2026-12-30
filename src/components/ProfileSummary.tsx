import { BadgeCheck, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import type { TelegramProfile } from '../shared/types.ts';
import { formatAccountType, formatBytes } from '../lib/format.ts';

interface ProfileSummaryProps {
  profile: TelegramProfile;
  todayCount: number;
  allStoriesCount: number;
  allLabel?: string;
  archivedCount?: number;
  totalBytes: number;
}

export function ProfileSummary({
  profile,
  todayCount,
  allStoriesCount,
  allLabel = 'All stories',
  archivedCount = 0,
  totalBytes,
}: ProfileSummaryProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const initials = profile.displayName
    .replace(/^@/, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || profile.username.slice(0, 2).toUpperCase();

  const totalStories = allStoriesCount;

  return (
    <section
      aria-label="Telegram profile summary"
      className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-5 sm:p-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-start gap-5">
        <div className="shrink-0">
          {profile.avatarUrl && !imgFailed ? (
            <img
              src={profile.avatarUrl}
              alt={`${profile.displayName} avatar`}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover border border-[#E4E7EC]"
            />
          ) : (
            <div
              aria-hidden="true"
              className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[#E0F2FE] text-[#005F92] flex items-center justify-center font-display text-xl font-semibold border border-[#BAE6FD]"
            >
              {initials}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-semibold text-[#0F172A] truncate">
                  {profile.displayName}
                </h2>
                {profile.verified ? (
                  <BadgeCheck
                    className="w-5 h-5 text-[#0077B6] shrink-0"
                    aria-label="Verified Telegram account"
                  />
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#64748B] mt-0.5">
                {profile.profileUrl.includes('/+') ||
                profile.username.startsWith('channel_') ||
                profile.username.startsWith('invite_') ? (
                  <span className="text-[13px] text-[#475569]">Private invite link</span>
                ) : (
                  <span className="font-mono text-[13px] text-[#475569]">
                    @{profile.username}
                  </span>
                )}
                <span aria-hidden="true">·</span>
                <span>{formatAccountType(profile.accountType)}</span>
                {profile.extraMeta ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{profile.extraMeta}</span>
                  </>
                ) : null}
              </div>
            </div>

            <a
              href={profile.profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] border border-[#E4E7EC] hover:border-[#CBD5E1] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Open on Telegram
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {profile.bio ? (
            <p className="text-sm text-[#475569] mt-3 max-w-[70ch] leading-relaxed">
              {profile.bio}
            </p>
          ) : null}

          {totalStories > 0 ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-4 pt-4 border-t border-[#E4E7EC] text-sm">
              <div>
                <span className="text-[#64748B] mr-1.5">Today</span>
                <span className="font-mono font-medium tabular-nums text-[#0F172A]">
                  {todayCount}
                </span>
              </div>
              <div>
                <span className="text-[#64748B] mr-1.5">{allLabel}</span>
                <span className="font-mono font-medium tabular-nums text-[#0F172A]">
                  {allStoriesCount}
                </span>
              </div>
              {archivedCount > 0 ? (
                <div>
                  <span className="text-[#64748B] mr-1.5">Archived</span>
                  <span className="font-mono font-medium tabular-nums text-[#0F172A]">
                    {archivedCount}
                  </span>
                </div>
              ) : null}
              <div>
                <span className="text-[#64748B] mr-1.5">Total size</span>
                <span className="font-mono font-medium tabular-nums text-[#0F172A]">
                  {formatBytes(totalBytes)}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
