import * as cheerio from 'cheerio';
import type { AccountType, TelegramProfile } from '../src/shared/types.ts';
import {
  isAllowedTelegramMediaUrl,
  isValidInviteHash,
  isValidUsername,
} from './validation.ts';

export interface PublicProfileResult {
  profile: TelegramProfile;
  rawAvatarUrl: string | null;
}

const REQUEST_TIMEOUT_MS = 10000;
const AVATAR_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_AVATAR_CACHE = 500;

const avatarUrlCache = new Map<string, { url: string | null; createdAt: number }>();

function pruneAvatarCache() {
  const now = Date.now();
  for (const [k, v] of avatarUrlCache.entries()) {
    if (now - v.createdAt > AVATAR_CACHE_TTL_MS) {
      avatarUrlCache.delete(k);
    }
  }
  if (avatarUrlCache.size > MAX_AVATAR_CACHE) {
    const excess = avatarUrlCache.size - MAX_AVATAR_CACHE;
    let i = 0;
    for (const k of avatarUrlCache.keys()) {
      avatarUrlCache.delete(k);
      i += 1;
      if (i >= excess) break;
    }
  }
}

export function getCachedAvatarUrl(username: string): string | null | undefined {
  const key = username.toLowerCase();
  const entry = avatarUrlCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.createdAt > AVATAR_CACHE_TTL_MS) {
    avatarUrlCache.delete(key);
    return undefined;
  }
  return entry.url;
}

export function getCachedInviteAvatarUrl(inviteHash: string): string | null | undefined {
  const key = `invite:${inviteHash}`;
  const entry = avatarUrlCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.createdAt > AVATAR_CACHE_TTL_MS) {
    avatarUrlCache.delete(key);
    return undefined;
  }
  return entry.url;
}

function detectAccountType(extraText: string, actionText: string, bioText: string): AccountType {
  const combined = `${extraText} ${actionText} ${bioText}`.toLowerCase();
  if (extraText.toLowerCase().includes('subscriber')) return 'channel';
  if (extraText.toLowerCase().includes('member')) return 'group';
  if (extraText.toLowerCase().includes('monthly user') || combined.includes('start bot')) return 'bot';
  if (extraText.toLowerCase().startsWith('@')) return 'user';
  if (actionText.toLowerCase().includes('send message')) return 'user';
  if (actionText.toLowerCase().includes('view in telegram') && combined.includes('channel')) return 'channel';
  return 'unknown';
}

export async function fetchPublicTelegramProfile(username: string): Promise<PublicProfileResult> {
  if (!isValidUsername(username)) {
    throw new Error('Invalid Telegram username format.');
  }

  const profileUrl = `https://t.me/${encodeURIComponent(username)}`;

  const response = await fetch(profileUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; StoryVaultProfilePreview/1.0)',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (response.status >= 300 && response.status < 400) {
    pruneAvatarCache();
    avatarUrlCache.set(username.toLowerCase(), { url: null, createdAt: Date.now() });
    return {
      profile: {
        username,
        displayName: `@${username}`,
        bio: '',
        avatarUrl: null,
        verified: false,
        accountType: 'unknown',
        extraMeta: null,
        profileUrl,
        notFound: true,
      },
      rawAvatarUrl: null,
    };
  }

  if (!response.ok) {
    throw new Error(`Telegram responded with status ${response.status}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const pageTitleText = $('.tgme_page_title span[dir="auto"]').first().text().trim()
    || $('.tgme_page_title').first().text().trim()
    || $('meta[property="og:title"]').attr('content')?.replace(/^Telegram:\s*Contact\s*@?/i, '').trim()
    || '';

  const pageExtra = $('.tgme_page_extra').first().text().trim();
  const pageDescription = $('.tgme_page_description').first().text().replace(/\s+/g, ' ').trim();
  const ogDescription = $('meta[property="og:description"]').attr('content')?.trim() || '';
  const actionText = $('.tgme_action_button_new').first().text().trim();
  const verified = $('.verified-icon').length > 0 || $('.tgme_page_title i.verified-icon').length > 0;

  const isNotFound =
    (!pageTitleText && !pageExtra) ||
    (pageDescription.toLowerCase().includes('if you have telegram, you can contact') && !pageTitleText);

  const rawImg =
    $('.tgme_page_photo_image').first().attr('src')?.trim()
    || $('meta[property="og:image"]').attr('content')?.trim()
    || null;

  let safeRawAvatar: string | null = null;
  if (rawImg && isAllowedTelegramMediaUrl(rawImg) && !rawImg.includes('telegram.org/img/t_logo')) {
    safeRawAvatar = rawImg;
  }

  pruneAvatarCache();
  avatarUrlCache.set(username.toLowerCase(), { url: safeRawAvatar, createdAt: Date.now() });

  const cleanBio =
    pageDescription && !pageDescription.toLowerCase().startsWith('if you have telegram, you can contact')
      ? pageDescription
      : ogDescription && !ogDescription.toLowerCase().startsWith('you can view and join')
        ? ogDescription
        : '';

  const cleanExtra =
    pageExtra && !pageExtra.toLowerCase().startsWith('@')
      ? pageExtra
      : null;

  const accountType = isNotFound ? 'unknown' : detectAccountType(pageExtra, actionText, cleanBio);

  return {
    profile: {
      username,
      displayName: pageTitleText || `@${username}`,
      bio: cleanBio,
      avatarUrl: safeRawAvatar ? `/api/avatar?username=${encodeURIComponent(username)}` : null,
      verified,
      accountType,
      extraMeta: cleanExtra,
      profileUrl,
      notFound: isNotFound,
    },
    rawAvatarUrl: safeRawAvatar,
  };
}

export async function fetchPublicTelegramInviteProfile(
  inviteHash: string
): Promise<PublicProfileResult> {
  if (!isValidInviteHash(inviteHash)) {
    throw new Error('Invalid Telegram invite hash format.');
  }

  const profileUrl = `https://t.me/+${encodeURIComponent(inviteHash)}`;
  const fallbackSlug = `invite_${inviteHash.slice(0, 10)}`;

  const response = await fetch(profileUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; StoryVaultProfilePreview/1.0)',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (response.status >= 300 && response.status < 400) {
    pruneAvatarCache();
    avatarUrlCache.set(`invite:${inviteHash}`, { url: null, createdAt: Date.now() });
    return {
      profile: {
        username: fallbackSlug,
        displayName: 'Private Telegram Channel',
        bio: '',
        avatarUrl: null,
        verified: false,
        accountType: 'channel',
        extraMeta: null,
        profileUrl,
        notFound: true,
      },
      rawAvatarUrl: null,
    };
  }

  if (!response.ok) {
    throw new Error(`Telegram responded with status ${response.status}`);
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const pageTitleText =
    $('.tgme_page_title span[dir="auto"]').first().text().trim() ||
    $('.tgme_page_title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.replace(/^Telegram:\s*Join Group Chat/i, '').trim() ||
    '';

  const pageExtra = $('.tgme_page_extra').first().text().trim();
  const pageDescription = $('.tgme_page_description').first().text().replace(/\s+/g, ' ').trim();
  const ogDescription = $('meta[property="og:description"]').attr('content')?.trim() || '';
  const actionText = $('.tgme_action_button_new').first().text().trim();
  const verified = $('.verified-icon').length > 0 || $('.tgme_page_title i.verified-icon').length > 0;

  const isNotFound =
    !pageTitleText ||
    pageTitleText.toLowerCase() === 'join group chat' && !pageExtra;

  const rawImg =
    $('.tgme_page_photo_image').first().attr('src')?.trim() ||
    $('meta[property="og:image"]').attr('content')?.trim() ||
    null;

  let safeRawAvatar: string | null = null;
  if (rawImg && isAllowedTelegramMediaUrl(rawImg) && !rawImg.includes('telegram.org/img/t_logo')) {
    safeRawAvatar = rawImg;
  }

  pruneAvatarCache();
  avatarUrlCache.set(`invite:${inviteHash}`, { url: safeRawAvatar, createdAt: Date.now() });

  const cleanBio =
    pageDescription && !pageDescription.toLowerCase().includes('you are invited to')
      ? pageDescription
      : ogDescription && !ogDescription.toLowerCase().includes('you are invited to')
        ? ogDescription
        : '';

  const cleanExtra = pageExtra && !pageExtra.toLowerCase().startsWith('@') ? pageExtra : null;
  const detectedType = detectAccountType(pageExtra, actionText, cleanBio);
  const accountType: AccountType = detectedType === 'unknown' ? 'channel' : detectedType;

  return {
    profile: {
      username: fallbackSlug,
      displayName: pageTitleText || 'Private Telegram Channel',
      bio: cleanBio,
      avatarUrl: safeRawAvatar ? `/api/avatar?invite=${encodeURIComponent(inviteHash)}` : null,
      verified,
      accountType,
      extraMeta: cleanExtra,
      profileUrl,
      notFound: isNotFound,
    },
    rawAvatarUrl: safeRawAvatar,
  };
}
