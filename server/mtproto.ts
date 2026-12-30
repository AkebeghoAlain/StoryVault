import crypto from 'node:crypto';
import type { StoryItem, StoryMediaType, TelegramProfile } from '../src/shared/types.ts';
import { sanitizeFilename } from './validation.ts';

interface CachedStoryRef {
  token: string;
  username: string;
  storyId: number;
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  type: StoryMediaType;
  media: unknown;
  createdAt: number;
  hasThumb: boolean;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 3000;
const MAX_THUMB_CACHE = 300;
const THUMB_CONCURRENCY = 4;
const PAGE_LIMIT = 100;
const MAX_PAGES = 200; // Safety guard: up to 20,000 stories per source

const storyCache = new Map<string, CachedStoryRef>();
const thumbBufferCache = new Map<string, { buffer: Buffer; createdAt: number }>();
const thumbInFlight = new Map<string, Promise<Buffer | null>>();
const entityCache = new Map<string, { entity: any; peer: any; createdAt: number }>();

let telegramModulePromise: Promise<any> | null = null;
let sessionsModulePromise: Promise<any> | null = null;
let clientPromise: Promise<any> | null = null;
let clientInstance: any = null;

// Simple async semaphore to cap concurrent MTProto thumbnail downloads
let activeThumbJobs = 0;
const thumbWaitQueue: Array<() => void> = [];

function acquireThumbSlot(): Promise<void> {
  if (activeThumbJobs < THUMB_CONCURRENCY) {
    activeThumbJobs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    thumbWaitQueue.push(() => {
      activeThumbJobs += 1;
      resolve();
    });
  });
}

function releaseThumbSlot(): void {
  activeThumbJobs = Math.max(0, activeThumbJobs - 1);
  const next = thumbWaitQueue.shift();
  if (next) next();
}

function pruneCache() {
  const now = Date.now();
  for (const [key, entry] of storyCache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS) {
      storyCache.delete(key);
      thumbBufferCache.delete(key);
    }
  }
  for (const [key, entry] of thumbBufferCache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS) {
      thumbBufferCache.delete(key);
    }
  }
  for (const [key, entry] of entityCache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS) {
      entityCache.delete(key);
    }
  }
  if (storyCache.size > MAX_CACHE_ENTRIES) {
    const excess = storyCache.size - MAX_CACHE_ENTRIES;
    let removed = 0;
    for (const key of storyCache.keys()) {
      storyCache.delete(key);
      thumbBufferCache.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  if (thumbBufferCache.size > MAX_THUMB_CACHE) {
    const excess = thumbBufferCache.size - MAX_THUMB_CACHE;
    let removed = 0;
    for (const key of thumbBufferCache.keys()) {
      thumbBufferCache.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function isMtprotoConfigured(): boolean {
  const apiId = Number.parseInt(process.env.TELEGRAM_API_ID || '', 10);
  const apiHash = (process.env.TELEGRAM_API_HASH || '').trim();
  const session = (process.env.TELEGRAM_SESSION || '').trim();
  return Number.isFinite(apiId) && apiId > 0 && apiHash.length >= 16 && session.length >= 20;
}

export async function disconnectTelegramClient(): Promise<void> {
  if (clientInstance) {
    try {
      await clientInstance.disconnect();
    } catch {
      // Ignore disconnect errors during shutdown
    }
    clientInstance = null;
  }
  clientPromise = null;
}

async function loadTelegramModule(): Promise<any> {
  if (!telegramModulePromise) {
    telegramModulePromise = import('telegram');
  }
  return telegramModulePromise;
}

async function loadSessionsModule(): Promise<any> {
  if (!sessionsModulePromise) {
    sessionsModulePromise = import('telegram/sessions/index.js');
  }
  return sessionsModulePromise;
}

async function getTelegramClient(): Promise<any> {
  if (!isMtprotoConfigured()) {
    throw new Error('MTPROTO_NOT_CONFIGURED');
  }

  if (clientInstance && clientInstance.connected) {
    return clientInstance;
  }

  if (clientPromise) {
    return clientPromise;
  }

  clientPromise = (async () => {
    const [telegramModule, sessionsModule] = await Promise.all([
      loadTelegramModule(),
      loadSessionsModule(),
    ]);

    const TelegramClient =
      telegramModule.TelegramClient || (telegramModule as any).default?.TelegramClient;
    const StringSession =
      sessionsModule.StringSession || (sessionsModule as any).default?.StringSession;

    if (!TelegramClient || !StringSession) {
      throw new Error('Failed to load Telegram MTProto client library.');
    }

    const apiId = Number.parseInt(process.env.TELEGRAM_API_ID || '', 10);
    const apiHash = (process.env.TELEGRAM_API_HASH || '').trim();
    const sessionStr = (process.env.TELEGRAM_SESSION || '').trim();

    const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
      connectionRetries: 3,
      useWSS: false,
      timeout: 15,
    });

    (client as any).setLogLevel('none');

    await client.connect();
    const authorized = await client.isUserAuthorized();
    if (!authorized) {
      await client.disconnect().catch(() => {});
      throw new Error('MTPROTO_AUTH_ERROR');
    }

    clientInstance = client;
    return client;
  })();

  try {
    return await clientPromise;
  } catch (err) {
    clientPromise = null;
    clientInstance = null;
    throw err;
  }
}

function toNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'bigint') return Number(val);
  if (val && typeof (val as any).toJSNumber === 'function') {
    const n = (val as any).toJSNumber();
    return Number.isFinite(n) ? n : null;
  }
  if (val && typeof (val as any).valueOf === 'function') {
    const v = Number((val as any).valueOf());
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

function registerStoryItem(
  rawStory: any,
  username: string,
  flags: { isPinned: boolean; isActive: boolean; isArchived: boolean }
): StoryItem | null {
  if (!rawStory || rawStory.className !== 'StoryItem') {
    return null;
  }

  const storyId = toNumber(rawStory.id);
  if (storyId === null) return null;

  const media = rawStory.media;
  if (!media) return null;

  let type: StoryMediaType = 'photo';
  let mimeType = 'image/jpeg';
  let ext = 'jpg';
  let durationSec: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let sizeBytes: number | null = null;
  let hasThumb = false;

  if (media.className === 'MessageMediaDocument' && media.document) {
    const doc = media.document;
    const docMime = typeof doc.mimeType === 'string' ? doc.mimeType : '';
    if (docMime.startsWith('video/') || !docMime) {
      type = 'video';
      mimeType = docMime || 'video/mp4';
      ext = docMime === 'video/webm' ? 'webm' : 'mp4';
    } else {
      type = 'photo';
      mimeType = docMime;
      ext = docMime.includes('png') ? 'png' : 'jpg';
    }

    sizeBytes = toNumber(doc.size);
    hasThumb = Array.isArray(doc.thumbs) && doc.thumbs.length > 0;

    if (Array.isArray(doc.attributes)) {
      for (const attr of doc.attributes) {
        if (attr.className === 'DocumentAttributeVideo') {
          durationSec = toNumber(attr.duration);
          width = toNumber(attr.w);
          height = toNumber(attr.h);
        } else if (attr.className === 'DocumentAttributeImageSize') {
          width = width ?? toNumber(attr.w);
          height = height ?? toNumber(attr.h);
        }
      }
    }
  } else if (media.className === 'MessageMediaPhoto' && media.photo) {
    type = 'photo';
    mimeType = 'image/jpeg';
    ext = 'jpg';
    const sizes: any[] = Array.isArray(media.photo.sizes) ? media.photo.sizes : [];
    hasThumb = sizes.length > 0;

    let bestSize = 0;
    for (const s of sizes) {
      const candidateBytes =
        toNumber(s.size) ??
        (Array.isArray(s.sizes)
          ? Math.max(...s.sizes.map((x: any) => toNumber(x) ?? 0), 0)
          : 0);
      if (candidateBytes > bestSize) {
        bestSize = candidateBytes;
        width = toNumber(s.w) ?? width;
        height = toNumber(s.h) ?? height;
      }
    }
    if (bestSize > 0) sizeBytes = bestSize;
  } else {
    return null;
  }

  const postedUnix = toNumber(rawStory.date);
  const postedAt = postedUnix
    ? new Date(postedUnix * 1000).toISOString()
    : new Date().toISOString();

  const expiresUnix = toNumber(rawStory.expireDate);
  const expiresAt = expiresUnix ? new Date(expiresUnix * 1000).toISOString() : null;

  const views = rawStory.views ? toNumber(rawStory.views.viewsCount) : null;
  const caption = typeof rawStory.caption === 'string' ? rawStory.caption : '';

  const datePrefix = postedAt.slice(0, 10);
  const filename = sanitizeFilename(
    `${username}_story_${storyId}_${datePrefix}.${ext}`,
    `story_${storyId}.${ext}`
  );
  const token = crypto.randomBytes(16).toString('hex');

  storyCache.set(token, {
    token,
    username,
    storyId,
    filename,
    mimeType,
    sizeBytes,
    type,
    media,
    createdAt: Date.now(),
    hasThumb,
  });

  return {
    id: storyId,
    token,
    username,
    type,
    postedAt,
    expiresAt,
    caption,
    durationSec,
    width,
    height,
    sizeBytes,
    views,
    isPinned: flags.isPinned,
    isActive: flags.isActive,
    isArchived: flags.isArchived,
    filename,
    mimeType,
    storyUrl: `https://t.me/${encodeURIComponent(username)}/s/${storyId}`,
    hasThumb,
  };
}

function getMinBatchId(batch: any[]): number | null {
  let minId: number | null = null;
  for (const item of batch) {
    const id = toNumber(item?.id);
    if (id !== null && id > 0) {
      if (minId === null || id < minId) minId = id;
    }
  }
  return minId;
}

async function resolveSkippedStories(
  client: any,
  Api: any,
  peer: any,
  skippedIds: number[]
): Promise<any[]> {
  if (skippedIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(skippedIds));
  const resolved: any[] = [];

  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    try {
      const res = await client.invoke(
        new Api.stories.GetStoriesByID({
          peer,
          id: chunk,
        })
      );
      const items: any[] = Array.isArray(res?.stories) ? res.stories : [];
      for (const item of items) {
        if (item?.className === 'StoryItem') {
          resolved.push(item);
        }
      }
    } catch {
      // Skip unreadable stubs rather than aborting the entire scan
    }
  }
  return resolved;
}

export interface MtprotoScanProgress {
  stage: 'active' | 'pinned' | 'thumbnails';
  percent: number;
  message: string;
  processedCount?: number;
  totalEstimate?: number;
}

export async function scanPeerStoriesViaMtproto(
  username: string,
  directStoryId: number | null,
  onProgress: (event: MtprotoScanProgress) => void
): Promise<{ stories: StoryItem[]; profilePatch?: Partial<TelegramProfile> }> {
  pruneCache();

  const [telegramModule, client] = await Promise.all([
    loadTelegramModule(),
    getTelegramClient(),
  ]);
  const Api = telegramModule.Api || (telegramModule as any).default?.Api;

  const cacheKey = username.toLowerCase();
  const cachedEntity = entityCache.get(cacheKey);
  let entity: any;
  let peer: any;

  if (cachedEntity && Date.now() - cachedEntity.createdAt < CACHE_TTL_MS) {
    entity = cachedEntity.entity;
    peer = cachedEntity.peer;
  } else {
    entity = await client.getEntity(username);
    peer = await client.getInputEntity(entity);
    entityCache.set(cacheKey, { entity, peer, createdAt: Date.now() });
  }

  const profilePatch: Partial<TelegramProfile> = {
    notFound: false,
  };
  if (entity?.verified) profilePatch.verified = true;
  if (entity?.className === 'Channel') {
    profilePatch.accountType = entity.broadcast ? 'channel' : 'group';
    if (typeof entity.participantsCount === 'number' && entity.participantsCount > 0) {
      profilePatch.extraMeta = `${entity.participantsCount.toLocaleString('en-US')} ${entity.broadcast ? 'subscribers' : 'members'}`;
    }
  } else if (entity?.className === 'User') {
    profilePatch.accountType = entity.bot ? 'bot' : 'user';
  }
  if (typeof entity?.firstName === 'string' || typeof entity?.lastName === 'string') {
    const full = [entity.firstName, entity.lastName].filter(Boolean).join(' ').trim();
    if (full) profilePatch.displayName = full;
  } else if (typeof entity?.title === 'string' && entity.title.trim()) {
    profilePatch.displayName = entity.title.trim();
  }

  const seenById = new Map<number, StoryItem>();
  const activeIds = new Set<number>();
  const pinnedIds = new Set<number>();
  const skippedToFetch = new Map<number, { isPinned: boolean; isActive: boolean; isArchived: boolean }>();

  const ingestRaw = (
    raw: any,
    flags: { isPinned: boolean; isActive: boolean; isArchived: boolean }
  ) => {
    const id = toNumber(raw?.id);
    if (id === null) return;

    if (flags.isActive) activeIds.add(id);
    if (flags.isPinned || raw?.pinned) pinnedIds.add(id);

    const existing = seenById.get(id);
    if (existing) {
      if (flags.isActive) existing.isActive = true;
      if (flags.isPinned || raw?.pinned) existing.isPinned = true;
      if (flags.isArchived) existing.isArchived = true;
      return;
    }

    if (raw?.className === 'StoryItemSkipped') {
      const prev = skippedToFetch.get(id);
      skippedToFetch.set(id, {
        isPinned: Boolean(prev?.isPinned || flags.isPinned),
        isActive: Boolean(prev?.isActive || flags.isActive),
        isArchived: Boolean(prev?.isArchived || flags.isArchived),
      });
      return;
    }

    if (raw?.className === 'StoryItem') {
      const item = registerStoryItem(raw, username, {
        isPinned: flags.isPinned || Boolean(raw.pinned),
        isActive: flags.isActive,
        isArchived: flags.isArchived,
      });
      if (item) {
        seenById.set(item.id, item);
      }
    }
  };

  // Direct single story URL lookup
  if (directStoryId !== null) {
    onProgress({
      stage: 'active',
      percent: 45,
      message: `Checking story #${directStoryId} on @${username}…`,
    });
    const byIdRes = await client.invoke(
      new Api.stories.GetStoriesByID({
        peer,
        id: [directStoryId],
      })
    );
    const items: any[] = Array.isArray(byIdRes?.stories) ? byIdRes.stories : [];
    for (const raw of items) {
      ingestRaw(raw, {
        isPinned: Boolean(raw?.pinned),
        isActive: true,
        isArchived: false,
      });
    }
    return {
      stories: Array.from(seenById.values()),
      profilePatch,
    };
  }

  onProgress({
    stage: 'active',
    percent: 28,
    message: `Scanning active, pinned, and archived stories for @${username}…`,
  });

  // Fetch active stories, first page of pinned stories, and first page of archive in parallel
  const [activeSettled, firstPinnedSettled, firstArchiveSettled] = await Promise.allSettled([
    client.invoke(new Api.stories.GetPeerStories({ peer })),
    client.invoke(new Api.stories.GetPinnedStories({ peer, offsetId: 0, limit: PAGE_LIMIT })),
    client.invoke(new Api.stories.GetStoriesArchive({ peer, offsetId: 0, limit: PAGE_LIMIT })),
  ]);

  if (activeSettled.status === 'fulfilled') {
    const activeList: any[] = Array.isArray(activeSettled.value?.stories?.stories)
      ? activeSettled.value.stories.stories
      : [];
    for (const raw of activeList) {
      ingestRaw(raw, {
        isPinned: Boolean(raw?.pinned),
        isActive: true,
        isArchived: false,
      });
    }
  }

  // Helper to paginate through remaining pages of GetPinnedStories or GetStoriesArchive
  const paginateSource = async (
    sourceLabel: string,
    firstResult: PromiseSettledResult<any>,
    flags: { isPinned: boolean; isArchived: boolean },
    fetchPage: (offsetId: number) => Promise<any>,
    pctStart: number,
    pctEnd: number
  ) => {
    if (firstResult.status !== 'fulfilled') return;

    let currentRes = firstResult.value;
    let totalCount = toNumber(currentRes?.count) ?? 0;
    let fetchedRawCount = 0;
    let lastOffset = 0;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch: any[] = Array.isArray(currentRes?.stories) ? currentRes.stories : [];
      if (batch.length === 0) break;

      const totalFromPage = toNumber(currentRes?.count) ?? 0;
      if (totalFromPage > totalCount) totalCount = totalFromPage;

      for (const raw of batch) {
        const id = toNumber(raw?.id);
        ingestRaw(raw, {
          isPinned: flags.isPinned || Boolean(raw?.pinned),
          isActive: id !== null && activeIds.has(id),
          isArchived: flags.isArchived,
        });
      }

      fetchedRawCount += batch.length;
      const ratio =
        totalCount > 0
          ? Math.min(fetchedRawCount / totalCount, 1)
          : Math.min((page + 1) / 4, 0.9);
      const pct = Math.round(pctStart + ratio * (pctEnd - pctStart));

      onProgress({
        stage: 'pinned',
        percent: pct,
        message:
          totalCount > 0
            ? `Scanning ${sourceLabel} (${Math.min(fetchedRawCount, totalCount)} of ${totalCount})…`
            : `Scanning ${sourceLabel} (${seenById.size + skippedToFetch.size} found)…`,
        processedCount: seenById.size + skippedToFetch.size,
        totalEstimate: totalCount > 0 ? Math.max(totalCount, seenById.size + skippedToFetch.size) : undefined,
      });

      const minId = getMinBatchId(batch);
      const shouldContinue =
        minId !== null &&
        minId > 0 &&
        minId !== lastOffset &&
        (totalCount > 0 ? fetchedRawCount < totalCount : batch.length >= PAGE_LIMIT);

      if (!shouldContinue) break;

      lastOffset = minId;
      try {
        currentRes = await fetchPage(minId);
      } catch {
        break;
      }
    }
  };

  await paginateSource(
    'pinned stories',
    firstPinnedSettled,
    { isPinned: true, isArchived: false },
    (offsetId) => client.invoke(new Api.stories.GetPinnedStories({ peer, offsetId, limit: PAGE_LIMIT })),
    38,
    72
  );

  // GetStoriesArchive succeeds for your own account and channels/groups you manage;
  // for other users' public profiles Telegram returns a permission error which Promise.allSettled ignores.
  await paginateSource(
    'archived stories',
    firstArchiveSettled,
    { isPinned: false, isArchived: true },
    (offsetId) => client.invoke(new Api.stories.GetStoriesArchive({ peer, offsetId, limit: PAGE_LIMIT })),
    72,
    88
  );

  // Resolve any StoryItemSkipped stubs returned in compact form so nothing available is dropped
  if (skippedToFetch.size > 0) {
    onProgress({
      stage: 'pinned',
      percent: 90,
      message: `Loading details for ${skippedToFetch.size} additional ${skippedToFetch.size === 1 ? 'story' : 'stories'}…`,
      processedCount: seenById.size,
      totalEstimate: seenById.size + skippedToFetch.size,
    });
    const resolvedItems = await resolveSkippedStories(
      client,
      Api,
      peer,
      Array.from(skippedToFetch.keys())
    );
    for (const raw of resolvedItems) {
      const id = toNumber(raw?.id);
      const flags = (id !== null && skippedToFetch.get(id)) || {
        isPinned: Boolean(raw?.pinned),
        isActive: id !== null && activeIds.has(id),
        isArchived: false,
      };
      const item = registerStoryItem(raw, username, flags);
      if (item && !seenById.has(item.id)) {
        seenById.set(item.id, item);
      }
    }
  }

  const stories = Array.from(seenById.values()).sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  onProgress({
    stage: 'thumbnails',
    percent: 96,
    message: `Preparing ${stories.length} ${stories.length === 1 ? 'story' : 'stories'}…`,
    processedCount: stories.length,
    totalEstimate: stories.length,
  });

  return { stories, profilePatch };
}

function registerChannelVideoMessage(
  msg: any,
  handleSlug: string,
  nowMs: number,
  buildPostUrl?: (msgId: number) => string
): StoryItem | null {
  if (!msg || msg.className !== 'Message') return null;
  const msgId = toNumber(msg.id);
  if (msgId === null) return null;

  const media = msg.media;
  if (!media) return null;

  let type: StoryMediaType = 'photo';
  let mimeType = 'image/jpeg';
  let ext = 'jpg';
  let sizeBytes: number | null = null;
  let hasThumb = false;
  let durationSec: number | null = null;
  let width: number | null = null;
  let height: number | null = null;

  if (media.className === 'MessageMediaDocument' && media.document) {
    const doc = media.document;
    const docMime = typeof doc.mimeType === 'string' ? doc.mimeType : '';
    const hasVideoAttr =
      Array.isArray(doc.attributes) &&
      doc.attributes.some((attr: any) => attr.className === 'DocumentAttributeVideo');

    if (docMime.startsWith('video/') || (!docMime && hasVideoAttr)) {
      type = 'video';
      mimeType = docMime || 'video/mp4';
      ext = docMime === 'video/webm' ? 'webm' : 'mp4';
    } else if (docMime.startsWith('image/')) {
      type = 'photo';
      mimeType = docMime;
      ext = docMime.includes('png') ? 'png' : docMime.includes('webp') ? 'webp' : 'jpg';
    } else {
      return null;
    }

    sizeBytes = toNumber(doc.size);
    hasThumb = Array.isArray(doc.thumbs) && doc.thumbs.length > 0;

    if (Array.isArray(doc.attributes)) {
      for (const attr of doc.attributes) {
        if (attr.className === 'DocumentAttributeVideo') {
          durationSec = toNumber(attr.duration);
          width = toNumber(attr.w);
          height = toNumber(attr.h);
        } else if (attr.className === 'DocumentAttributeImageSize') {
          width = width ?? toNumber(attr.w);
          height = height ?? toNumber(attr.h);
        }
      }
    }
  } else if (media.className === 'MessageMediaPhoto' && media.photo) {
    type = 'photo';
    mimeType = 'image/jpeg';
    ext = 'jpg';
    const sizes: any[] = Array.isArray(media.photo.sizes) ? media.photo.sizes : [];
    hasThumb = sizes.length > 0;

    let bestSize = 0;
    for (const s of sizes) {
      const candidateBytes =
        toNumber(s.size) ??
        (Array.isArray(s.sizes)
          ? Math.max(...s.sizes.map((x: any) => toNumber(x) ?? 0), 0)
          : 0);
      if (candidateBytes > bestSize) {
        bestSize = candidateBytes;
        width = toNumber(s.w) ?? width;
        height = toNumber(s.h) ?? height;
      }
    }
    if (bestSize > 0) sizeBytes = bestSize;
  } else {
    return null;
  }

  const postedUnix = toNumber(msg.date);
  const postedMs = postedUnix ? postedUnix * 1000 : nowMs;
  const postedAt = new Date(postedMs).toISOString();
  const isToday = nowMs - postedMs <= 24 * 60 * 60 * 1000;
  const isPinned = Boolean(msg.pinned);
  const views = toNumber(msg.views);
  const caption = typeof msg.message === 'string' ? msg.message : '';

  const datePrefix = postedAt.slice(0, 10);
  const mediaLabel = type === 'video' ? 'video' : 'photo';
  const filename = sanitizeFilename(
    `${handleSlug}_${mediaLabel}_${msgId}_${datePrefix}.${ext}`,
    `${mediaLabel}_${msgId}.${ext}`
  );
  const token = crypto.randomBytes(16).toString('hex');

  storyCache.set(token, {
    token,
    username: handleSlug,
    storyId: msgId,
    filename,
    mimeType,
    sizeBytes,
    type,
    media,
    createdAt: Date.now(),
    hasThumb,
  });

  return {
    id: msgId,
    token,
    username: handleSlug,
    type,
    postedAt,
    expiresAt: null,
    caption,
    durationSec,
    width,
    height,
    sizeBytes,
    views,
    isPinned,
    isActive: isToday,
    isArchived: false,
    filename,
    mimeType,
    storyUrl: buildPostUrl
      ? buildPostUrl(msgId)
      : `https://t.me/${encodeURIComponent(handleSlug)}/${msgId}`,
    hasThumb,
  };
}

async function resolveChannelEntityByInvite(
  client: any,
  Api: any,
  inviteHash: string,
  onProgress: (event: MtprotoScanProgress) => void
): Promise<{ entity: any; peer: any }> {
  const cacheKey = `invite:${inviteHash}`;
  const cached = entityCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < CACHE_TTL_MS) {
    return { entity: cached.entity, peer: cached.peer };
  }

  onProgress({
    stage: 'active',
    percent: 16,
    message: 'Checking Telegram invite link…',
  });

  const inviteInfo = await client.invoke(
    new Api.messages.CheckChatInvite({ hash: inviteHash })
  );

  let entity: any = null;
  if (
    inviteInfo?.className === 'ChatInviteAlready' ||
    inviteInfo?.className === 'ChatInvitePeek'
  ) {
    entity = inviteInfo.chat;
  } else if (inviteInfo?.className === 'ChatInvite') {
    if (inviteInfo.requestNeeded) {
      throw new Error('INVITE_REQUEST_NEEDED');
    }
    onProgress({
      stage: 'active',
      percent: 20,
      message: `Joining "${inviteInfo.title || 'channel'}" to read photos & videos…`,
    });
    try {
      const joined = await client.invoke(
        new Api.messages.ImportChatInvite({ hash: inviteHash })
      );
      const chats: any[] = Array.isArray(joined?.chats) ? joined.chats : [];
      entity = chats[0] ?? null;
    } catch (joinErr: any) {
      const joinMsg = typeof joinErr?.message === 'string' ? joinErr.message : '';
      if (joinMsg.includes('USER_ALREADY_PARTICIPANT')) {
        const recheck = await client.invoke(
          new Api.messages.CheckChatInvite({ hash: inviteHash })
        );
        entity = recheck?.chat ?? null;
      } else {
        throw joinErr;
      }
    }
  }

  if (!entity) {
    throw new Error('INVITE_HASH_INVALID');
  }

  const peer = await client.getInputEntity(entity);
  entityCache.set(cacheKey, { entity, peer, createdAt: Date.now() });
  return { entity, peer };
}

export async function scanChannelVideosViaMtproto(
  target: { username: string | null; inviteHash: string | null },
  directPostId: number | null,
  onProgress: (event: MtprotoScanProgress) => void
): Promise<{ stories: StoryItem[]; profilePatch?: Partial<TelegramProfile> }> {
  pruneCache();

  const [telegramModule, client] = await Promise.all([
    loadTelegramModule(),
    getTelegramClient(),
  ]);
  const Api = telegramModule.Api || (telegramModule as any).default?.Api;

  let entity: any;
  let peer: any;

  if (target.inviteHash) {
    const resolved = await resolveChannelEntityByInvite(
      client,
      Api,
      target.inviteHash,
      onProgress
    );
    entity = resolved.entity;
    peer = resolved.peer;
  } else if (target.username) {
    const cacheKey = target.username.toLowerCase();
    const cachedEntity = entityCache.get(cacheKey);
    if (cachedEntity && Date.now() - cachedEntity.createdAt < CACHE_TTL_MS) {
      entity = cachedEntity.entity;
      peer = cachedEntity.peer;
    } else {
      entity = await client.getEntity(target.username);
      peer = await client.getInputEntity(entity);
      entityCache.set(cacheKey, { entity, peer, createdAt: Date.now() });
    }
  } else {
    throw new Error('USERNAME_INVALID');
  }

  const entityUsername =
    typeof entity?.username === 'string' && entity.username.trim()
      ? entity.username.trim()
      : null;
  const numericId = toNumber(entity?.id);
  const handleSlug = sanitizeFilename(
    entityUsername ||
      target.username ||
      (numericId ? `channel_${numericId}` : `invite_${(target.inviteHash || '').slice(0, 10)}`),
    'channel'
  );
  const displayLabel =
    entityUsername
      ? `@${entityUsername}`
      : typeof entity?.title === 'string' && entity.title.trim()
        ? entity.title.trim()
        : target.username
          ? `@${target.username}`
          : 'private channel';

  const buildPostUrl = (msgId: number): string => {
    if (entityUsername) {
      return `https://t.me/${encodeURIComponent(entityUsername)}/${msgId}`;
    }
    if (numericId && numericId > 0) {
      return `https://t.me/c/${numericId}/${msgId}`;
    }
    if (target.inviteHash) {
      return `https://t.me/+${encodeURIComponent(target.inviteHash)}`;
    }
    return `https://t.me/${encodeURIComponent(handleSlug)}/${msgId}`;
  };

  const profilePatch: Partial<TelegramProfile> = {
    username: handleSlug,
    notFound: false,
  };
  if (entityUsername) {
    profilePatch.profileUrl = `https://t.me/${encodeURIComponent(entityUsername)}`;
  } else if (target.inviteHash) {
    profilePatch.profileUrl = `https://t.me/+${encodeURIComponent(target.inviteHash)}`;
  }
  if (entity?.verified) profilePatch.verified = true;
  if (entity?.className === 'Channel') {
    profilePatch.accountType = entity.broadcast ? 'channel' : 'group';
    if (typeof entity.participantsCount === 'number' && entity.participantsCount > 0) {
      profilePatch.extraMeta = `${entity.participantsCount.toLocaleString('en-US')} ${entity.broadcast ? 'subscribers' : 'members'}`;
    }
  } else if (entity?.className === 'Chat') {
    profilePatch.accountType = 'group';
    if (typeof entity.participantsCount === 'number' && entity.participantsCount > 0) {
      profilePatch.extraMeta = `${entity.participantsCount.toLocaleString('en-US')} members`;
    }
  } else if (entity?.className === 'User') {
    profilePatch.accountType = entity.bot ? 'bot' : 'user';
  }
  if (typeof entity?.title === 'string' && entity.title.trim()) {
    profilePatch.displayName = entity.title.trim();
  } else if (typeof entity?.firstName === 'string' || typeof entity?.lastName === 'string') {
    const full = [entity.firstName, entity.lastName].filter(Boolean).join(' ').trim();
    if (full) profilePatch.displayName = full;
  }

  const nowMs = Date.now();
  const seenById = new Map<number, StoryItem>();

  if (directPostId !== null) {
    onProgress({
      stage: 'active',
      percent: 45,
      message: `Checking post #${directPostId} on ${displayLabel}…`,
    });
    const res = await client.invoke(
      new Api.channels.GetMessages({
        channel: peer,
        id: [new Api.InputMessageID({ id: directPostId })],
      })
    );
    const items: any[] = Array.isArray(res?.messages) ? res.messages : [];
    for (const msg of items) {
      const parsed = registerChannelVideoMessage(msg, handleSlug, nowMs, buildPostUrl);
      if (parsed) seenById.set(parsed.id, parsed);
    }
    return {
      stories: Array.from(seenById.values()),
      profilePatch,
    };
  }

  onProgress({
    stage: 'active',
    percent: 24,
    message: `Scanning photos and videos in ${displayLabel}…`,
  });

  const maxMediaPages = 100; // Safety guard: up to 10,000 media posts per channel
  let offsetId = 0;
  let totalCount = 0;
  let fetchedRaw = 0;

  for (let page = 0; page < maxMediaPages; page += 1) {
    const res = await client.invoke(
      new Api.messages.Search({
        peer,
        q: '',
        filter: new Api.InputMessagesFilterPhotoVideo(),
        minDate: 0,
        maxDate: 0,
        offsetId,
        addOffset: 0,
        limit: PAGE_LIMIT,
        maxId: 0,
        minId: 0,
        hash: 0,
      })
    );

    const pageTotal = toNumber(res?.count) ?? 0;
    if (pageTotal > totalCount) totalCount = pageTotal;

    const batch: any[] = Array.isArray(res?.messages) ? res.messages : [];
    if (batch.length === 0) break;

    for (const msg of batch) {
      const parsed = registerChannelVideoMessage(msg, handleSlug, nowMs, buildPostUrl);
      if (parsed && !seenById.has(parsed.id)) {
        seenById.set(parsed.id, parsed);
      }
    }

    fetchedRaw += batch.length;
    const ratio =
      totalCount > 0
        ? Math.min(fetchedRaw / totalCount, 1)
        : Math.min((page + 1) / 5, 0.9);
    const pct = Math.round(30 + ratio * 64);

    onProgress({
      stage: 'pinned',
      percent: pct,
      message:
        totalCount > 0
          ? `Scanning photos & videos (${Math.min(fetchedRaw, totalCount)} of ${totalCount})…`
          : `Scanning photos & videos (${seenById.size} found)…`,
      processedCount: seenById.size,
      totalEstimate: totalCount > 0 ? Math.max(totalCount, seenById.size) : undefined,
    });

    const minId = getMinBatchId(batch);
    const shouldContinue =
      minId !== null &&
      minId > 0 &&
      minId !== offsetId &&
      (totalCount > 0 ? fetchedRaw < totalCount : batch.length >= PAGE_LIMIT);

    if (!shouldContinue) break;
    offsetId = minId;
  }

  const stories = Array.from(seenById.values()).sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
  );

  onProgress({
    stage: 'thumbnails',
    percent: 96,
    message: `Preparing ${stories.length} ${stories.length === 1 ? 'post' : 'posts'}…`,
    processedCount: stories.length,
    totalEstimate: stories.length,
  });

  return { stories, profilePatch };
}

export function getCachedStoryRef(token: string): CachedStoryRef | null {
  return storyCache.get(token) ?? null;
}

export async function downloadStoryMediaBuffer(
  token: string,
  onByteProgress?: (downloaded: number, total: number) => void
): Promise<{ buffer: Buffer; ref: CachedStoryRef } | null> {
  const ref = getCachedStoryRef(token);
  if (!ref) return null;

  const client = await getTelegramClient();
  const result = await client.downloadMedia(ref.media, {
    progressCallback: onByteProgress
      ? (received: any, total: any) => {
          const r = toNumber(received) ?? 0;
          const t = toNumber(total) ?? ref.sizeBytes ?? 0;
          onByteProgress(r, t);
        }
      : undefined,
  });

  if (!result) return null;
  const buffer = Buffer.isBuffer(result) ? result : Buffer.from(result);
  return { buffer, ref };
}

export async function getStoryThumbnailBuffer(token: string): Promise<Buffer | null> {
  const cached = thumbBufferCache.get(token);
  if (cached && Date.now() - cached.createdAt < CACHE_TTL_MS) {
    return cached.buffer;
  }

  const inFlight = thumbInFlight.get(token);
  if (inFlight) {
    return inFlight;
  }

  const ref = getCachedStoryRef(token);
  if (!ref) return null;

  const promise = (async (): Promise<Buffer | null> => {
    await acquireThumbSlot();
    try {
      const client = await getTelegramClient();
      const media: any = ref.media;

      let result: any = null;
      if (media?.className === 'MessageMediaPhoto' && media.photo) {
        const sizes: any[] = Array.isArray(media.photo.sizes) ? media.photo.sizes : [];
        const thumbSize = sizes.find((s) => s.type === 'm' || s.type === 'x') || sizes[0];
        result = await client.downloadMedia(media, thumbSize ? { thumb: thumbSize } : {});
      } else if (media?.className === 'MessageMediaDocument' && media.document) {
        const thumbs: any[] = Array.isArray(media.document.thumbs) ? media.document.thumbs : [];
        const thumb =
          thumbs.find((t) => t.className === 'PhotoSize' || t.className === 'PhotoSizeProgressive') ||
          thumbs[0];
        if (!thumb) return null;
        result = await client.downloadMedia(media, { thumb });
      }

      if (!result) return null;
      const buffer = Buffer.isBuffer(result) ? result : Buffer.from(result);
      thumbBufferCache.set(token, { buffer, createdAt: Date.now() });
      return buffer;
    } catch {
      return null;
    } finally {
      releaseThumbSlot();
      thumbInFlight.delete(token);
    }
  })();

  thumbInFlight.set(token, promise);
  return promise;
}
