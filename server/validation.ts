const USERNAME_REGEX = /^[a-zA-Z0-9_]{4,32}$/;
const INVITE_HASH_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

const ALLOWED_TELEGRAM_HOSTS = new Set([
  't.me',
  'www.t.me',
  'telegram.me',
  'www.telegram.me',
  'telegram.org',
  'www.telegram.org',
]);

export interface ParsedTelegramInput {
  username: string | null;
  directStoryId: number | null;
  inviteHash: string | null;
}

export function parseTelegramInput(rawInput: string): ParsedTelegramInput | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 200) {
    return null;
  }

  // Handle full URLs (strictly allowlisted Telegram hosts)
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_TELEGRAM_HOSTS.has(host)) {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return null;
    }

    // Invite link format: https://t.me/+<hash>
    if (segments[0].startsWith('+')) {
      const hash = segments[0].slice(1);
      if (!INVITE_HASH_REGEX.test(hash)) {
        return null;
      }
      return {
        username: null,
        directStoryId: null,
        inviteHash: hash,
      };
    }

    // Legacy invite link format: https://t.me/joinchat/<hash>
    if (segments[0].toLowerCase() === 'joinchat' && segments.length >= 2) {
      const hash = segments[1];
      if (!INVITE_HASH_REGEX.test(hash)) {
        return null;
      }
      return {
        username: null,
        directStoryId: null,
        inviteHash: hash,
      };
    }

    const candidateUser = segments[0];
    if (!USERNAME_REGEX.test(candidateUser)) {
      return null;
    }

    // Direct story URL format: https://t.me/<username>/s/<storyId>
    if (segments.length >= 3 && segments[1] === 's' && /^\d{1,12}$/.test(segments[2])) {
      return {
        username: candidateUser,
        directStoryId: Number.parseInt(segments[2], 10),
        inviteHash: null,
      };
    }

    // Direct channel post URL format: https://t.me/<channel>/<postId>
    if (segments.length >= 2 && /^\d{1,12}$/.test(segments[1])) {
      return {
        username: candidateUser,
        directStoryId: Number.parseInt(segments[1], 10),
        inviteHash: null,
      };
    }

    return {
      username: candidateUser,
      directStoryId: null,
      inviteHash: null,
    };
  }

  // Handle t.me/... or telegram.me/... without scheme
  const withoutScheme = trimmed.replace(/^(?:www\.)?(?:t\.me|telegram\.me)\//i, '');
  if (withoutScheme !== trimmed) {
    return parseTelegramInput(`https://t.me/${withoutScheme}`);
  }

  // Handle raw +<inviteHash>
  if (trimmed.startsWith('+')) {
    const hash = trimmed.slice(1);
    if (!INVITE_HASH_REGEX.test(hash)) {
      return null;
    }
    return {
      username: null,
      directStoryId: null,
      inviteHash: hash,
    };
  }

  // Handle plain username with optional leading @
  const cleaned = trimmed.replace(/^@+/, '');
  if (!USERNAME_REGEX.test(cleaned)) {
    return null;
  }

  return {
    username: cleaned,
    directStoryId: null,
    inviteHash: null,
  };
}

export function isValidUsername(username: string): boolean {
  return USERNAME_REGEX.test(username);
}

export function isValidInviteHash(hash: string): boolean {
  return INVITE_HASH_REGEX.test(hash);
}

/**
 * Validates external Telegram CDN image URLs to prevent SSRF attacks.
 * Blocks private, loopback, and link-local addresses and non-HTTPS schemes.
 */
export function isAllowedTelegramMediaUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();

  // Explicitly block loopback, IP literals, and metadata endpoints
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.startsWith('[')
  ) {
    return false;
  }

  if (ALLOWED_TELEGRAM_HOSTS.has(host)) {
    return true;
  }

  // Official Telegram CDN media domains (*.telesco.pe, *.cdn-telegram.org)
  if (host.endsWith('.telesco.pe') || host === 'telesco.pe') {
    return true;
  }

  if (host.endsWith('.cdn-telegram.org') || host === 'cdn-telegram.org') {
    return true;
  }

  return false;
}

export function sanitizeFilename(name: string, fallback = 'story'): string {
  const base = name
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 120);

  return base.length > 0 ? base : fallback;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateBucket>();

  return function checkRateLimit(key: string): boolean {
    const now = Date.now();

    // Periodically prune expired buckets to avoid memory growth
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) {
          buckets.delete(k);
        }
      }
    }

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }

    if (existing.count >= maxRequests) {
      return false;
    }

    existing.count += 1;
    return true;
  };
}
