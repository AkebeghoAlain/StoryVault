import 'dotenv/config';
import * as archiverNs from 'archiver';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScanProgressEvent, TelegramProfile, ZipProgressEvent } from './src/shared/types.ts';
import {
  disconnectTelegramClient,
  downloadStoryMediaBuffer,
  getCachedStoryRef,
  getStoryThumbnailBuffer,
  isMtprotoConfigured,
  scanChannelVideosViaMtproto,
  scanPeerStoriesViaMtproto,
} from './server/mtproto.ts';
import {
  fetchPublicTelegramInviteProfile,
  fetchPublicTelegramProfile,
  getCachedAvatarUrl,
  getCachedInviteAvatarUrl,
} from './server/publicProfile.ts';
import {
  createRateLimiter,
  isAllowedTelegramMediaUrl,
  isValidInviteHash,
  isValidUsername,
  parseTelegramInput,
  sanitizeFilename,
} from './server/validation.ts';

const createZipArchive = (options: { zlib?: { level?: number } }) => {
  const ns = archiverNs as unknown as {
    ZipArchive?: new (opts: { zlib?: { level?: number } }) => archiverNs.Archiver;
    default?: (format: string, opts: { zlib?: { level?: number } }) => archiverNs.Archiver;
  };
  if (typeof ns.ZipArchive === 'function') {
    return new ns.ZipArchive(options);
  }
  if (typeof ns.default === 'function') {
    return ns.default('zip', options);
  }
  throw new Error('Zip archive module is unavailable.');
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

// Security headers (same-origin API, no wildcard CORS)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const scanRateLimit = createRateLimiter(30, 60 * 1000);
const mediaRateLimit = createRateLimiter(300, 60 * 1000);
const zipRateLimit = createRateLimiter(15, 60 * 1000);

interface ZipJob {
  id: string;
  username: string;
  tokens: string[];
  filename: string;
  state: ZipProgressEvent;
  listeners: Set<(evt: ZipProgressEvent) => void>;
  createdAt: number;
}

const zipJobs = new Map<string, ZipJob>();
const ZIP_JOB_TTL_MS = 15 * 60 * 1000;

function pruneZipJobs() {
  const now = Date.now();
  for (const [id, job] of zipJobs.entries()) {
    if (now - job.createdAt > ZIP_JOB_TTL_MS) {
      zipJobs.delete(id);
    }
  }
}

function emitZipProgress(job: ZipJob) {
  for (const listener of job.listeners) {
    listener(job.state);
  }
}

function getClientKey(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function sendSse(res: express.Response, data: unknown) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

// Lightweight health check for free-tier uptime monitors and container probes
app.get('/api/healthz', (_req, res) => {
  res.json({ ok: true });
});

// Capabilities check (exposes only boolean readiness, never secret values)
app.get('/api/capabilities', (_req, res) => {
  res.json({
    mtprotoConfigured: isMtprotoConfigured(),
  });
});

// Proxied Telegram profile avatar (SSRF-allowlisted to official Telegram CDN hosts)
app.get('/api/avatar', async (req, res) => {
  if (!mediaRateLimit(getClientKey(req))) {
    res.status(429).send('Too many requests');
    return;
  }

  const rawUsername = typeof req.query.username === 'string' ? req.query.username.trim() : '';
  const rawInvite = typeof req.query.invite === 'string' ? req.query.invite.trim() : '';

  if (!rawUsername && !rawInvite) {
    res.status(400).send('Invalid username');
    return;
  }

  if (rawInvite && !isValidInviteHash(rawInvite)) {
    res.status(400).send('Invalid invite hash');
    return;
  }

  if (!rawInvite && !isValidUsername(rawUsername)) {
    res.status(400).send('Invalid username');
    return;
  }

  try {
    let rawAvatarUrl: string | null | undefined;
    if (rawInvite) {
      rawAvatarUrl = getCachedInviteAvatarUrl(rawInvite);
      if (rawAvatarUrl === undefined) {
        const pub = await fetchPublicTelegramInviteProfile(rawInvite);
        rawAvatarUrl = pub.rawAvatarUrl;
      }
    } else {
      rawAvatarUrl = getCachedAvatarUrl(rawUsername);
      if (rawAvatarUrl === undefined) {
        const pub = await fetchPublicTelegramProfile(rawUsername);
        rawAvatarUrl = pub.rawAvatarUrl;
      }
    }
    if (!rawAvatarUrl || !isAllowedTelegramMediaUrl(rawAvatarUrl)) {
      res.status(404).send('Avatar not available');
      return;
    }

    const upstream = await fetch(rawAvatarUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });

    if (!upstream.ok) {
      res.status(404).send('Avatar not available');
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      res.status(415).send('Invalid media type');
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength > 2 * 1024 * 1024) {
      res.status(413).send('Image too large');
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(Buffer.from(arrayBuf));
  } catch {
    res.status(404).send('Avatar unavailable');
  }
});

// SSE Profile & Story Scan Stream
app.get('/api/scan/stream', async (req, res) => {
  if (!scanRateLimit(getClientKey(req))) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }

  const rawInput = typeof req.query.input === 'string' ? req.query.input : '';
  const parsed = parseTelegramInput(rawInput);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const push = (event: ScanProgressEvent) => {
    if (!clientClosed && !res.writableEnded) {
      sendSse(res, event);
    }
  };

  if (!parsed || !parsed.username) {
    push({
      stage: 'error',
      percent: 0,
      message: parsed?.inviteHash
        ? 'Invite links are supported in the Channel Media tab.'
        : 'Invalid Telegram username or link.',
      error: parsed?.inviteHash
        ? 'Switch to the Channel Media tab to scan private invite links like https://t.me/+... For Story Saver, enter a public @username or profile link.'
        : 'Enter a valid Telegram username (for example @durov) or a https://t.me/username link.',
    });
    res.end();
    return;
  }

  const { username, directStoryId } = parsed;
  const configured = isMtprotoConfigured();

  push({
    stage: 'validating',
    percent: 10,
    message: `Validating @${username}…`,
    mtprotoConfigured: configured,
  });

  const fallbackProfile: TelegramProfile = {
    username,
    displayName: `@${username}`,
    bio: '',
    avatarUrl: null,
    verified: false,
    accountType: 'unknown',
    extraMeta: null,
    profileUrl: `https://t.me/${encodeURIComponent(username)}`,
    notFound: false,
  };

  // If MTProto is NOT configured, fetch public profile metadata only
  if (!configured) {
    let profile;
    try {
      push({
        stage: 'profile',
        percent: 30,
        message: `Looking up public profile for @${username}…`,
        mtprotoConfigured: false,
      });
      const pubResult = await fetchPublicTelegramProfile(username);
      profile = pubResult.profile;
    } catch (err) {
      push({
        stage: 'error',
        percent: 0,
        message: 'Could not reach Telegram profile.',
        error: err instanceof Error ? err.message : 'Unable to fetch Telegram profile metadata.',
        mtprotoConfigured: false,
      });
      res.end();
      return;
    }

    if (clientClosed) {
      res.end();
      return;
    }

    if (profile.notFound) {
      push({
        stage: 'complete',
        percent: 100,
        message: `No public profile found for @${username}.`,
        profile,
        stories: [],
        mtprotoConfigured: false,
        notice: {
          code: 'PROFILE_NOT_FOUND',
          title: `Profile @${username} was not found`,
          detail: 'Check the spelling or verify that this username exists on Telegram.',
        },
      });
      res.end();
      return;
    }

    push({
      stage: 'complete',
      percent: 100,
      message: `Loaded public profile preview for @${username}.`,
      profile,
      stories: [],
      mtprotoConfigured: false,
      notice: {
        code: 'MTPROTO_NOT_CONFIGURED',
        title: 'Story archive scanning requires Telegram MTProto session credentials',
        detail:
          'Telegram does not expose profile story streams on public web pages. Add TELEGRAM_API_ID, TELEGRAM_API_HASH, and TELEGRAM_SESSION to your server environment variables to scan active and pinned stories and download media.',
      },
    });
    res.end();
    return;
  }

  // Run public profile metadata lookup and MTProto story scan concurrently for faster turnaround
  let latestPublicProfile = fallbackProfile;
  const publicProfilePromise = fetchPublicTelegramProfile(username)
    .then((resPub) => {
      latestPublicProfile = resPub.profile;
      if (!resPub.profile.notFound) {
        push({
          stage: 'profile',
          percent: 20,
          message: `Loaded profile details for @${username}…`,
          profile: resPub.profile,
          mtprotoConfigured: true,
        });
      }
      return resPub.profile;
    })
    .catch(() => fallbackProfile);

  try {
    push({
      stage: 'profile',
      percent: 15,
      message: `Resolving @${username} and starting story scan…`,
      mtprotoConfigured: true,
    });

    const [mtprotoResult, publicProfile] = await Promise.all([
      scanPeerStoriesViaMtproto(username, directStoryId, (progress) => {
        push({
          stage: progress.stage,
          percent: progress.percent,
          message: progress.message,
          processedCount: progress.processedCount,
          totalEstimate: progress.totalEstimate,
          profile: latestPublicProfile,
          mtprotoConfigured: true,
        });
      }),
      publicProfilePromise,
    ]);

    if (clientClosed) {
      res.end();
      return;
    }

    const mergedProfile = {
      ...publicProfile,
      ...mtprotoResult.profilePatch,
    };

    const count = mtprotoResult.stories.length;
    push({
      stage: 'complete',
      percent: 100,
      message:
        count === 0
          ? `Scan complete — no active, pinned, or archived stories available on @${username}.`
          : `Found ${count} ${count === 1 ? 'story' : 'stories'} available on @${username}.`,
      profile: mergedProfile,
      stories: mtprotoResult.stories,
      processedCount: count,
      totalEstimate: count,
      mtprotoConfigured: true,
      notice:
        count === 0
          ? {
              code: 'NO_STORIES',
              title: 'No stories currently available on this profile',
              detail:
                'This account has no active (24-hour), pinned, or archived stories visible to your Telegram session.',
            }
          : undefined,
    });
  } catch (err: any) {
    const profile = await publicProfilePromise;
    const msg = typeof err?.message === 'string' ? err.message : '';
    if (msg === 'MTPROTO_AUTH_ERROR') {
      push({
        stage: 'complete',
        percent: 100,
        message: 'Telegram session authorization failed.',
        profile,
        stories: [],
        mtprotoConfigured: false,
        notice: {
          code: 'MTPROTO_AUTH_ERROR',
          title: 'Telegram session is expired or invalid',
          detail:
            'Verify that TELEGRAM_API_ID, TELEGRAM_API_HASH, and TELEGRAM_SESSION are valid in your server environment and restart the server.',
        },
      });
    } else if (
      msg.includes('USERNAME_NOT_OCCUPIED') ||
      msg.includes('USERNAME_INVALID') ||
      msg.includes('Cannot find any entity') ||
      msg.includes('No user has')
    ) {
      push({
        stage: 'complete',
        percent: 100,
        message: `No Telegram account found for @${username}.`,
        profile: { ...profile, notFound: true },
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'PROFILE_NOT_FOUND',
          title: `Profile @${username} was not found`,
          detail: 'Check the spelling or verify that this username exists on Telegram.',
        },
      });
    } else if (
      msg.includes('FLOOD_WAIT') ||
      err?.errorMessage === 'FLOOD' ||
      /a wait of (\d+) seconds/i.test(msg)
    ) {
      const waitMatch = msg.match(/a wait of (\d+) seconds/i);
      const waitSec =
        typeof err?.seconds === 'number'
          ? err.seconds
          : waitMatch
            ? Number.parseInt(waitMatch[1], 10)
            : null;
      const waitHint =
        waitSec && waitSec > 0
          ? `Telegram temporarily rate-limited username lookups. Please wait about ${waitSec >= 60 ? `${Math.ceil(waitSec / 60)} minute${Math.ceil(waitSec / 60) === 1 ? '' : 's'}` : `${waitSec} seconds`} before scanning again.`
          : 'Wait a short while before scanning this profile again.';
      push({
        stage: 'complete',
        percent: 100,
        message: 'Telegram rate limit reached.',
        profile,
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'RATE_LIMITED',
          title: 'Telegram temporarily rate-limited this request',
          detail: waitHint,
        },
      });
    } else {
      push({
        stage: 'error',
        percent: 0,
        message: 'Failed to scan stories from Telegram.',
        profile,
        mtprotoConfigured: true,
        error: msg || 'An unexpected error occurred while reading stories from Telegram.',
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// SSE Channel Videos Scan Stream
app.get('/api/channel/scan/stream', async (req, res) => {
  if (!scanRateLimit(getClientKey(req))) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }

  const rawInput = typeof req.query.input === 'string' ? req.query.input : '';
  const parsed = parseTelegramInput(rawInput);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const push = (event: ScanProgressEvent) => {
    if (!clientClosed && !res.writableEnded) {
      sendSse(res, event);
    }
  };

  if (!parsed || (!parsed.username && !parsed.inviteHash)) {
    push({
      stage: 'error',
      percent: 0,
      message: 'Invalid Telegram channel username or link.',
      error: 'Enter a valid Telegram channel link (for example https://t.me/+invitehash or https://t.me/channel) or @channel username.',
    });
    res.end();
    return;
  }

  const { username, inviteHash, directStoryId } = parsed;
  const targetLabel = username ? `@${username}` : 'invite link';
  const fallbackSlug = username || `invite_${(inviteHash || '').slice(0, 10)}`;
  const targetProfileUrl = username
    ? `https://t.me/${encodeURIComponent(username)}`
    : `https://t.me/+${encodeURIComponent(inviteHash || '')}`;
  const configured = isMtprotoConfigured();

  push({
    stage: 'validating',
    percent: 10,
    message: `Validating ${targetLabel}…`,
    mtprotoConfigured: configured,
  });

  const fallbackProfile: TelegramProfile = {
    username: fallbackSlug,
    displayName: username ? `@${username}` : 'Private Telegram Channel',
    bio: '',
    avatarUrl: null,
    verified: false,
    accountType: 'channel',
    extraMeta: null,
    profileUrl: targetProfileUrl,
    notFound: false,
  };

  const fetchPreviewProfile = () =>
    inviteHash
      ? fetchPublicTelegramInviteProfile(inviteHash)
      : fetchPublicTelegramProfile(username!);

  if (!configured) {
    try {
      const pubResult = await fetchPreviewProfile();
      if (pubResult.profile.notFound) {
        push({
          stage: 'complete',
          percent: 100,
          message: username
            ? `No public channel found for @${username}.`
            : 'This Telegram invite link appears invalid or expired.',
          profile: pubResult.profile,
          stories: [],
          mtprotoConfigured: false,
          notice: {
            code: inviteHash ? 'INVITE_INVALID' : 'PROFILE_NOT_FOUND',
            title: username
              ? `Channel @${username} was not found`
              : 'Invite link is invalid or expired',
            detail: username
              ? 'Check the spelling or verify that this channel exists on Telegram.'
              : 'Double-check the full https://t.me/+... invite link or request a fresh invite link.',
          },
        });
      } else {
        push({
          stage: 'complete',
          percent: 100,
          message: `Loaded public preview for ${pubResult.profile.displayName}.`,
          profile: pubResult.profile,
          stories: [],
          mtprotoConfigured: false,
          notice: {
            code: 'MTPROTO_NOT_CONFIGURED',
            title: 'Channel media scanning requires Telegram MTProto session credentials',
            detail:
              'Add TELEGRAM_API_ID, TELEGRAM_API_HASH, and TELEGRAM_SESSION to your server environment variables to scan and download photos and videos from Telegram channels.',
          },
        });
      }
    } catch (err) {
      push({
        stage: 'error',
        percent: 0,
        message: 'Could not reach Telegram channel.',
        error: err instanceof Error ? err.message : 'Unable to fetch Telegram channel metadata.',
        mtprotoConfigured: false,
      });
    } finally {
      res.end();
    }
    return;
  }

  let latestPublicProfile = fallbackProfile;
  const publicProfilePromise = fetchPreviewProfile()
    .then((resPub) => {
      latestPublicProfile = resPub.profile;
      if (!resPub.profile.notFound) {
        push({
          stage: 'profile',
          percent: 18,
          message: `Loaded channel details for ${resPub.profile.displayName}…`,
          profile: resPub.profile,
          mtprotoConfigured: true,
        });
      }
      return resPub.profile;
    })
    .catch(() => fallbackProfile);

  try {
    push({
      stage: 'profile',
      percent: 14,
      message: inviteHash
        ? 'Resolving Telegram invite link and scanning photos & videos…'
        : `Resolving @${username} and scanning channel photos & videos…`,
      mtprotoConfigured: true,
    });

    const [mtprotoResult, publicProfile] = await Promise.all([
      scanChannelVideosViaMtproto(
        { username, inviteHash },
        directStoryId,
        (progress) => {
          push({
            stage: progress.stage,
            percent: progress.percent,
            message: progress.message,
            processedCount: progress.processedCount,
            totalEstimate: progress.totalEstimate,
            profile: latestPublicProfile,
            mtprotoConfigured: true,
          });
        }
      ),
      publicProfilePromise,
    ]);

    if (clientClosed) {
      res.end();
      return;
    }

    const mergedProfile = {
      ...publicProfile,
      ...mtprotoResult.profilePatch,
    };

    const count = mtprotoResult.stories.length;
    const summaryLabel = mergedProfile.displayName || targetLabel;
    push({
      stage: 'complete',
      percent: 100,
      message:
        count === 0
          ? `Scan complete — no photos or videos found in ${summaryLabel}.`
          : `Found ${count} ${count === 1 ? 'post' : 'posts'} in ${summaryLabel}.`,
      profile: mergedProfile,
      stories: mtprotoResult.stories,
      processedCount: count,
      totalEstimate: count,
      mtprotoConfigured: true,
      notice:
        count === 0
          ? {
              code: 'NO_STORIES',
              title: 'No photos or videos currently available in this channel',
              detail:
                'This channel has no photo or video posts visible to your Telegram session.',
            }
          : undefined,
    });
  } catch (err: any) {
    const profile = await publicProfilePromise;
    const msg = typeof err?.message === 'string' ? err.message : '';
    if (msg === 'MTPROTO_AUTH_ERROR') {
      push({
        stage: 'complete',
        percent: 100,
        message: 'Telegram session authorization failed.',
        profile,
        stories: [],
        mtprotoConfigured: false,
        notice: {
          code: 'MTPROTO_AUTH_ERROR',
          title: 'Telegram session is expired or invalid',
          detail:
            'Verify that TELEGRAM_API_ID, TELEGRAM_API_HASH, and TELEGRAM_SESSION are valid in your server environment and restart the server.',
        },
      });
    } else if (
      msg.includes('INVITE_REQUEST_NEEDED') ||
      msg.includes('INVITE_REQUEST_SENT')
    ) {
      push({
        stage: 'complete',
        percent: 100,
        message: 'Admin approval is required to access this channel.',
        profile,
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'INVITE_APPROVAL_REQUIRED',
          title: 'This channel requires admin approval to join',
          detail:
            'Join the channel with your Telegram account first and wait for an admin to approve your request, then scan the invite link again.',
        },
      });
    } else if (
      msg.includes('INVITE_HASH_INVALID') ||
      msg.includes('INVITE_HASH_EXPIRED') ||
      msg.includes('INVITE_HASH_EMPTY')
    ) {
      push({
        stage: 'complete',
        percent: 100,
        message: 'This Telegram invite link is invalid or expired.',
        profile: { ...profile, notFound: true },
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'INVITE_INVALID',
          title: 'Invite link is invalid or expired',
          detail:
            'Double-check the full https://t.me/+... link or request a fresh invite link from the channel.',
        },
      });
    } else if (msg.includes('CHANNEL_PRIVATE')) {
      push({
        stage: 'complete',
        percent: 100,
        message: 'This channel is private and cannot be accessed.',
        profile,
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'INVITE_INVALID',
          title: 'Unable to access private channel',
          detail:
            'Your Telegram session does not have access to this channel. Make sure your account is a member or has not been banned.',
        },
      });
    } else if (msg.includes('CHANNELS_TOO_MUCH')) {
      push({
        stage: 'complete',
        percent: 100,
        message: 'Telegram channel limit reached on your session account.',
        profile,
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'RATE_LIMITED',
          title: 'Your Telegram account has joined too many channels',
          detail:
            'Leave a few unused channels on the Telegram session account before joining a new private invite link.',
        },
      });
    } else if (
      msg.includes('USERNAME_NOT_OCCUPIED') ||
      msg.includes('USERNAME_INVALID') ||
      msg.includes('Cannot find any entity') ||
      msg.includes('No user has')
    ) {
      push({
        stage: 'complete',
        percent: 100,
        message: username
          ? `No Telegram channel found for @${username}.`
          : 'This Telegram channel link could not be resolved.',
        profile: { ...profile, notFound: true },
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'PROFILE_NOT_FOUND',
          title: username
            ? `Channel @${username} was not found`
            : 'Channel link was not found',
          detail: 'Check the spelling or verify that this channel link is valid on Telegram.',
        },
      });
    } else if (
      msg.includes('FLOOD_WAIT') ||
      err?.errorMessage === 'FLOOD' ||
      /a wait of (\d+) seconds/i.test(msg)
    ) {
      push({
        stage: 'complete',
        percent: 100,
        message: 'Telegram rate limit reached.',
        profile,
        stories: [],
        mtprotoConfigured: true,
        notice: {
          code: 'RATE_LIMITED',
          title: 'Telegram temporarily rate-limited this request',
          detail: 'Wait a short while before scanning this channel again.',
        },
      });
    } else {
      push({
        stage: 'error',
        percent: 0,
        message: 'Failed to scan videos from Telegram channel.',
        profile,
        mtprotoConfigured: true,
        error: msg || 'An unexpected error occurred while reading videos from Telegram.',
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// Story thumbnail preview endpoint
app.get('/api/media/thumb/:token', async (req, res) => {
  if (!mediaRateLimit(getClientKey(req))) {
    res.status(429).send('Too many requests');
    return;
  }

  const token = req.params.token;
  if (!/^[a-f0-9]{32}$/.test(token)) {
    res.status(400).send('Invalid token');
    return;
  }

  const buffer = await getStoryThumbnailBuffer(token);
  if (!buffer) {
    res.status(404).send('Thumbnail unavailable');
    return;
  }

  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=1800');
  res.send(buffer);
});

// Story inline preview or single-file download endpoint
app.get('/api/media/download/:token', async (req, res) => {
  if (!mediaRateLimit(getClientKey(req))) {
    res.status(429).send('Too many requests');
    return;
  }

  const token = req.params.token;
  if (!/^[a-f0-9]{32}$/.test(token)) {
    res.status(400).send('Invalid token');
    return;
  }

  const inline = req.query.inline === '1';

  try {
    const result = await downloadStoryMediaBuffer(token);
    if (!result) {
      res.status(404).json({ error: 'Story expired from cache. Please re-scan the profile.' });
      return;
    }

    const safeName = sanitizeFilename(result.ref.filename, 'story.bin');
    res.setHeader('Content-Type', result.ref.mimeType);
    res.setHeader('Content-Length', String(result.buffer.byteLength));
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(result.buffer);
  } catch {
    res.status(502).json({ error: 'Unable to download story media from Telegram.' });
  }
});

// Create a tracked batch ZIP archive job
app.post('/api/zip/create', (req, res) => {
  if (!zipRateLimit(getClientKey(req))) {
    res.status(429).json({ error: 'Too many archive requests. Please wait a moment.' });
    return;
  }

  pruneZipJobs();

  const body = req.body ?? {};
  const rawUsername = typeof body.username === 'string' ? body.username.trim() : 'telegram';
  const safeUser = isValidUsername(rawUsername) ? rawUsername : 'telegram';
  const rawTokens: unknown[] = Array.isArray(body.tokens) ? body.tokens : [];
  const rawLabel = typeof body.label === 'string' ? body.label.trim().toLowerCase() : 'stories';
  const archiveLabel =
    rawLabel === 'videos' ||
    rawLabel === 'photos' ||
    rawLabel === 'channel_videos' ||
    rawLabel === 'channel_media'
      ? rawLabel
      : 'stories';

  const validTokens = rawTokens
    .filter((t): t is string => typeof t === 'string' && /^[a-f0-9]{32}$/.test(t))
    .slice(0, 2000);

  if (validTokens.length === 0) {
    res.status(400).json({ error: 'Select at least one story to download as a ZIP archive.' });
    return;
  }

  const cachedRefs = validTokens
    .map((t) => getCachedStoryRef(t))
    .filter((r): r is NonNullable<typeof r> => r !== null);

  if (cachedRefs.length === 0) {
    res.status(404).json({ error: 'Selected stories have expired from cache. Please re-scan the profile.' });
    return;
  }

  const totalBytesEstimate = cachedRefs.reduce((acc, r) => acc + (r.sizeBytes ?? 0), 0);
  const jobId = crypto.randomBytes(16).toString('hex');
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = sanitizeFilename(`${safeUser}_telegram_${archiveLabel}_${dateStamp}.zip`, 'telegram_stories.zip');

  const job: ZipJob = {
    id: jobId,
    username: safeUser,
    tokens: cachedRefs.map((r) => r.token),
    filename,
    state: {
      jobId,
      status: 'queued',
      percent: 0,
      completedFiles: 0,
      totalFiles: cachedRefs.length,
      currentFile: '',
      bytesPacked: 0,
      totalBytesEstimate,
    },
    listeners: new Set(),
    createdAt: Date.now(),
  };

  zipJobs.set(jobId, job);
  res.json({
    jobId,
    filename,
    totalFiles: cachedRefs.length,
    totalBytesEstimate,
  });
});

// Live SSE progress stream for a batch ZIP job
app.get('/api/zip/progress/:jobId', (req, res) => {
  const jobId = req.params.jobId;
  if (!/^[a-f0-9]{32}$/.test(jobId)) {
    res.status(400).end();
    return;
  }

  const job = zipJobs.get(jobId);
  if (!job) {
    res.status(404).end();
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  sendSse(res, job.state);

  const listener = (evt: ZipProgressEvent) => {
    if (!res.writableEnded) {
      sendSse(res, evt);
      if (evt.status === 'complete' || evt.status === 'error') {
        res.end();
      }
    }
  };

  job.listeners.add(listener);
  res.on('close', () => {
    job.listeners.delete(listener);
  });
});

// Streaming ZIP download endpoint
app.get('/api/zip/download/:jobId', async (req, res) => {
  const jobId = req.params.jobId;
  if (!/^[a-f0-9]{32}$/.test(jobId)) {
    res.status(400).send('Invalid job ID');
    return;
  }

  const job = zipJobs.get(jobId);
  if (!job) {
    res.status(404).send('ZIP job not found or expired');
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(job.filename, 'stories.zip')}"`);
  res.setHeader('Cache-Control', 'no-store');

  const archive = createZipArchive({
    // Store mode: MP4/JPEG media are already compressed, so packing is fast and crisp
    zlib: { level: 0 },
  });

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      aborted = true;
      archive.abort();
    }
  });

  archive.on('error', () => {
    job.state = {
      ...job.state,
      status: 'error',
      error: 'Archive stream failed while creating ZIP file.',
    };
    emitZipProgress(job);
    if (!res.headersSent) {
      res.status(500).end();
    }
  });

  archive.pipe(res);

  job.state = {
    ...job.state,
    status: 'running',
    percent: 2,
    currentFile: 'Starting archive…',
  };
  emitZipProgress(job);

  // Pre-compute collision-free entry names so concurrent downloads stay safely named
  const usedNames = new Set<string>();
  const workItems: Array<{ token: string; entryName: string }> = [];
  for (let i = 0; i < job.tokens.length; i += 1) {
    const token = job.tokens[i];
    const ref = getCachedStoryRef(token);
    if (!ref) continue;
    let entryName = sanitizeFilename(ref.filename, `story_${i + 1}.bin`);
    if (usedNames.has(entryName)) {
      const dotIdx = entryName.lastIndexOf('.');
      const stem = dotIdx > 0 ? entryName.slice(0, dotIdx) : entryName;
      const ext = dotIdx > 0 ? entryName.slice(dotIdx) : '';
      entryName = `${stem}_${i + 1}${ext}`;
    }
    usedNames.add(entryName);
    workItems.push({ token, entryName });
  }

  const totalWork = workItems.length;
  let nextIndex = 0;
  let completedFiles = 0;
  let bytesPacked = 0;
  const envConcurrency = Number.parseInt(process.env.ZIP_CONCURRENCY || '', 10);
  const defaultConcurrency = process.env.NODE_ENV === 'production' ? 2 : 4;
  const ZIP_CONCURRENCY = Number.isFinite(envConcurrency)
    ? Math.max(1, Math.min(6, envConcurrency))
    : defaultConcurrency;

  const runWorker = async () => {
    while (!aborted) {
      const idx = nextIndex;
      if (idx >= totalWork) break;
      nextIndex += 1;

      const { token, entryName } = workItems[idx];
      const downloaded = await downloadStoryMediaBuffer(token);
      if (aborted) break;

      if (downloaded) {
        archive.append(downloaded.buffer, { name: entryName });
        bytesPacked += downloaded.buffer.byteLength;
      }

      completedFiles += 1;
      const pct = totalWork > 0 ? Math.min(98, Math.round((completedFiles / totalWork) * 95) + 2) : 98;
      job.state = {
        ...job.state,
        status: 'running',
        percent: pct,
        completedFiles,
        totalFiles: totalWork,
        currentFile: entryName,
        bytesPacked,
      };
      emitZipProgress(job);
    }
  };

  try {
    const workerCount = Math.min(ZIP_CONCURRENCY, Math.max(totalWork, 1));
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (!aborted) {
      await archive.finalize();
      job.state = {
        ...job.state,
        status: 'complete',
        percent: 100,
        completedFiles: totalWork,
        totalFiles: totalWork,
        currentFile: job.filename,
        bytesPacked,
      };
      emitZipProgress(job);
    }
  } catch {
    job.state = {
      ...job.state,
      status: 'error',
      error: 'Stopped while downloading media from Telegram.',
    };
    emitZipProgress(job);
    if (!res.writableEnded) {
      res.end();
    }
  } finally {
    setTimeout(() => {
      zipJobs.delete(jobId);
    }, 60 * 1000);
  }
});

// Mount Vite in development or serve built dist/ in production
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const cwdDist = path.resolve(process.cwd(), 'dist');
    const distDir = fs.existsSync(path.resolve(cwdDist, 'index.html'))
      ? cwdDist
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1d', index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found' });
        return;
      }
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const port = Number.parseInt(process.env.PORT || '3000', 10);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`StoryVault server listening on http://localhost:${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      void disconnectTelegramClient().finally(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start StoryVault server:', err);
  process.exit(1);
});
