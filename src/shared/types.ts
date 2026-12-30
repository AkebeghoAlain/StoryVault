export type AccountType = 'user' | 'channel' | 'group' | 'bot' | 'unknown';

export interface TelegramProfile {
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  verified: boolean;
  accountType: AccountType;
  extraMeta: string | null;
  profileUrl: string;
  notFound?: boolean;
}

export type StoryMediaType = 'photo' | 'video';

export interface StoryItem {
  id: number;
  token: string;
  username: string;
  type: StoryMediaType;
  postedAt: string;
  expiresAt: string | null;
  caption: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  views: number | null;
  isPinned: boolean;
  isActive: boolean;
  isArchived?: boolean;
  filename: string;
  mimeType: string;
  storyUrl: string;
  hasThumb: boolean;
}

export interface ScanProgressEvent {
  stage: 'validating' | 'profile' | 'active' | 'pinned' | 'thumbnails' | 'complete' | 'error';
  percent: number;
  message: string;
  processedCount?: number;
  totalEstimate?: number;
  profile?: TelegramProfile;
  stories?: StoryItem[];
  mtprotoConfigured?: boolean;
  notice?: {
    code:
      | 'MTPROTO_NOT_CONFIGURED'
      | 'MTPROTO_AUTH_ERROR'
      | 'PROFILE_NOT_FOUND'
      | 'NO_STORIES'
      | 'RATE_LIMITED'
      | 'DIRECT_STORY_ONLY'
      | 'INVITE_INVALID'
      | 'INVITE_APPROVAL_REQUIRED';
    title: string;
    detail: string;
  };
  error?: string;
}

export interface ZipProgressEvent {
  jobId: string;
  status: 'queued' | 'running' | 'complete' | 'error';
  percent: number;
  completedFiles: number;
  totalFiles: number;
  currentFile: string;
  bytesPacked: number;
  totalBytesEstimate: number;
  error?: string;
}

export interface CapabilitiesResponse {
  mtprotoConfigured: boolean;
}

export interface RecentScanEntry {
  username: string;
  displayName: string;
  accountType: AccountType;
  storyCount: number;
  scannedAt: string;
  profileUrl?: string;
}
