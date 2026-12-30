import {
  Archive,
  Grid2x2,
  List,
  Search,
} from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ProfileSummary } from './ProfileSummary.tsx';
import { ProgressPanel } from './ProgressPanel.tsx';
import { StoryCard } from './StoryCard.tsx';
import { StoryLightbox } from './StoryLightbox.tsx';
import { StoryTable } from './StoryTable.tsx';
import {
  clearRecentScans,
  formatBytes,
  loadRecentScans,
  saveRecentScan,
  triggerBrowserDownload,
} from '../lib/format.ts';
import type {
  RecentScanEntry,
  ScanProgressEvent,
  StoryItem,
  TelegramProfile,
  ZipProgressEvent,
} from '../shared/types.ts';

type WorkspaceMode = 'stories' | 'channel_videos';
type FilterKey = 'all' | 'today' | 'archived' | 'video' | 'photo';
type SortKey = 'newest' | 'oldest' | 'largest';
type ViewMode = 'grid' | 'list';

interface ProgressBarState {
  active: boolean;
  tone: 'active' | 'complete' | 'error';
  title: string;
  message: string;
  percent: number;
  metaText?: string;
}

interface MediaArchiveWorkspaceProps {
  mode: WorkspaceMode;
  active: boolean;
  resetSignal: number;
}

export function MediaArchiveWorkspace({
  mode,
  active,
  resetSignal,
}: MediaArchiveWorkspaceProps) {
  const isChannel = mode === 'channel_videos';
  const scanEndpoint = isChannel ? '/api/channel/scan/stream' : '/api/scan/stream';
  const storageKey = isChannel
    ? 'storyvault_recent_channels_v1'
    : 'storyvault_recent_scans_v1';
  const exampleHandles = isChannel
    ? ['telegram', 'durov']
    : ['durov', 'telegram', 'fragment'];

  const noun = isChannel ? 'video' : 'story';
  const nounPlural = isChannel ? 'videos' : 'stories';
  const inputId = isChannel ? 'tg-channel' : 'tg-username';

  const inputRef = useRef<HTMLInputElement>(null);
  const scanSourceRef = useRef<EventSource | null>(null);
  const zipSourceRef = useRef<EventSource | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const lastResetRef = useRef(resetSignal);

  const [query, setQuery] = useState('');
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);

  const [scanBar, setScanBar] = useState<ProgressBarState | null>(null);
  const [downloadBar, setDownloadBar] = useState<ProgressBarState | null>(null);

  const [profile, setProfile] = useState<TelegramProfile | null>(null);
  const [items, setItems] = useState<StoryItem[]>([]);
  const [notice, setNotice] = useState<ScanProgressEvent['notice'] | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);

  const [filter, setFilter] = useState<FilterKey>('all');
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [selectedTokens, setSelectedTokens] = useState<Set<string>>(new Set());

  const [previewToken, setPreviewToken] = useState<string | null>(null);
  const [downloadingToken, setDownloadingToken] = useState<string | null>(null);
  const [singleDownloadPercent, setSingleDownloadPercent] = useState<number | null>(null);
  const [zipBusy, setZipBusy] = useState(false);

  useEffect(() => {
    setRecentScans(loadRecentScans(storageKey));

    return () => {
      scanSourceRef.current?.close();
      zipSourceRef.current?.close();
      downloadAbortRef.current?.abort();
    };
  }, [storageKey]);

  const stopActiveScan = useCallback(() => {
    if (scanSourceRef.current) {
      scanSourceRef.current.close();
      scanSourceRef.current = null;
    }
  }, []);

  // Respond when user clicks "New Scan" in TopBar while this tab is active
  useEffect(() => {
    if (resetSignal === lastResetRef.current) return;
    lastResetRef.current = resetSignal;
    if (!active) return;

    stopActiveScan();
    setQuery('');
    setInputError(null);
    setScanBar(null);
    setProfile(null);
    setItems([]);
    setNotice(null);
    setSelectedTokens(new Set());
    setPreviewToken(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => inputRef.current?.focus(), 120);
  }, [active, resetSignal, stopActiveScan]);

  const handleCancelScan = useCallback(() => {
    stopActiveScan();
    setScanBar({
      active: false,
      tone: 'error',
      title: 'Scan cancelled',
      message: isChannel
        ? 'Stopped before finishing channel scan.'
        : 'Stopped before finishing profile scan.',
      percent: 0,
    });
  }, [isChannel, stopActiveScan]);

  const startScan = useCallback(
    (rawTarget: string) => {
      const cleaned = rawTarget.trim();
      if (!cleaned) {
        setInputError(
          isChannel
            ? 'Enter a Telegram channel invite link (https://t.me/+...), channel URL, or @channel username.'
            : 'Enter a Telegram username (for example @durov) or a t.me profile link.'
        );
        inputRef.current?.focus();
        return;
      }

      setInputError(null);
      stopActiveScan();
      setNotice(null);
      setProfile(null);
      setItems([]);
      setSelectedTokens(new Set());
      setPreviewToken(null);
      setFilter('all');

      setScanBar({
        active: true,
        tone: 'active',
        title: isChannel ? 'Scanning Telegram channel' : 'Scanning Telegram profile',
        message: `Connecting to scan ${cleaned}…`,
        percent: 5,
      });

      const es = new EventSource(`${scanEndpoint}?input=${encodeURIComponent(cleaned)}`);
      scanSourceRef.current = es;

      es.onmessage = (event) => {
        let payload: ScanProgressEvent;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }

        if (payload.profile) {
          setProfile(payload.profile);
        }

        if (payload.stage === 'error') {
          stopActiveScan();
          setScanBar({
            active: false,
            tone: 'error',
            title: 'Scan failed',
            message:
              payload.error ||
              payload.message ||
              (isChannel ? 'Unable to scan this channel.' : 'Unable to scan this profile.'),
            percent: 0,
          });
          return;
        }

        if (payload.stage === 'complete') {
          stopActiveScan();
          const found = Array.isArray(payload.stories) ? payload.stories : [];
          setItems(found);
          setNotice(payload.notice ?? null);

          if (found.length > 0) {
            setSelectedTokens(new Set(found.map((s) => s.token)));
          }

          if (payload.profile && !payload.profile.notFound) {
            const updatedRecent = saveRecentScan(
              {
                username: payload.profile.username,
                displayName: payload.profile.displayName,
                accountType: payload.profile.accountType,
                storyCount: found.length,
                scannedAt: new Date().toISOString(),
                profileUrl: payload.profile.profileUrl,
              },
              storageKey
            );
            setRecentScans(updatedRecent);
          }

          setScanBar({
            active: false,
            tone: 'complete',
            title:
              found.length > 0
                ? 'Scan complete'
                : isChannel
                  ? 'Channel loaded'
                  : 'Profile loaded',
            message: payload.message,
            percent: 100,
            metaText:
              found.length > 0
                ? `${found.length} ${found.length === 1 ? noun : nounPlural}`
                : undefined,
          });
          return;
        }

        const metaText =
          typeof payload.processedCount === 'number'
            ? payload.totalEstimate
              ? `${payload.processedCount} / ${payload.totalEstimate}`
              : `${payload.processedCount} found`
            : undefined;

        setScanBar({
          active: true,
          tone: 'active',
          title: isChannel ? 'Scanning Telegram channel' : 'Scanning Telegram profile',
          message: payload.message,
          percent: payload.percent,
          metaText,
        });
      };

      es.onerror = () => {
        stopActiveScan();
        setScanBar((prev) => {
          if (prev && !prev.active) return prev;
          return {
            active: false,
            tone: 'error',
            title: 'Connection interrupted',
            message: 'Lost connection while scanning. Please try again.',
            percent: prev?.percent ?? 0,
          };
        });
      };
    },
    [isChannel, noun, nounPlural, scanEndpoint, stopActiveScan, storageKey]
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    startScan(query);
  };

  const filteredItems = useMemo(() => {
    const filtered = items.filter((item) => {
      if (filter === 'today') return item.isActive;
      if (filter === 'archived') return Boolean(item.isArchived);
      if (filter === 'video') return item.type === 'video';
      if (filter === 'photo') return item.type === 'photo';
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      if (sortBy === 'oldest') {
        return new Date(a.postedAt).getTime() - new Date(b.postedAt).getTime();
      }
      if (sortBy === 'largest') {
        return (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0);
      }
      return new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime();
    });

    if (filter === 'all') {
      const todayItems = sorted.filter((s) => s.isActive);
      if (isChannel) {
        const earlierItems = sorted.filter((s) => !s.isActive);
        return [...todayItems, ...earlierItems];
      }
      const pinnedItems = sorted.filter((s) => !s.isActive && s.isPinned);
      const archivedItems = sorted.filter((s) => !s.isActive && !s.isPinned && s.isArchived);
      const otherItems = sorted.filter((s) => !s.isActive && !s.isPinned && !s.isArchived);
      return [...todayItems, ...pinnedItems, ...archivedItems, ...otherItems];
    }

    return sorted;
  }, [filter, isChannel, items, sortBy]);

  const groupedSections = useMemo(() => {
    if (filter !== 'all') return null;

    const todayItems = filteredItems.filter((s) => s.isActive);
    const sections: Array<{
      id: string;
      title: string;
      subtitle: string;
      items: StoryItem[];
    }> = [];

    if (isChannel) {
      const earlierItems = filteredItems.filter((s) => !s.isActive);
      if (todayItems.length > 0) {
        sections.push({
          id: 'today',
          title: 'Today',
          subtitle: 'Posted in the last 24 hours',
          items: todayItems,
        });
      }
      if (earlierItems.length > 0) {
        sections.push({
          id: 'earlier',
          title: 'Earlier videos',
          subtitle: 'Saved from channel video history',
          items: earlierItems,
        });
      }
      return sections.length > 1 || todayItems.length > 0 ? sections : null;
    }

    const pinnedItems = filteredItems.filter((s) => !s.isActive && (s.isPinned || !s.isArchived));
    const archivedItems = filteredItems.filter((s) => !s.isActive && !s.isPinned && s.isArchived);

    if (todayItems.length > 0) {
      sections.push({
        id: 'today',
        title: 'Today',
        subtitle: 'Currently live on story',
        items: todayItems,
      });
    }
    if (pinnedItems.length > 0) {
      sections.push({
        id: 'pinned',
        title: 'Pinned on profile',
        subtitle: 'Saved stories from profile history',
        items: pinnedItems,
      });
    }
    if (archivedItems.length > 0) {
      sections.push({
        id: 'archived',
        title: 'Archived',
        subtitle: 'Expired stories accessible to your session',
        items: archivedItems,
      });
    }

    return sections.length > 1 || todayItems.length > 0 ? sections : null;
  }, [filter, filteredItems, isChannel]);

  const counts = useMemo(() => {
    let activeCount = 0;
    let pinned = 0;
    let archived = 0;
    let video = 0;
    let photo = 0;
    let totalBytes = 0;
    for (const s of items) {
      if (s.isActive) activeCount += 1;
      if (s.isPinned) pinned += 1;
      if (s.isArchived) archived += 1;
      const sz = s.sizeBytes ?? 0;
      if (s.type === 'video') video += 1;
      if (s.type === 'photo') photo += 1;
      totalBytes += sz;
    }
    return { active: activeCount, pinned, archived, video, photo, totalBytes };
  }, [items]);

  const selectionSummary = useMemo(() => {
    let bytes = 0;
    let videos = 0;
    let photos = 0;
    for (const s of items) {
      if (selectedTokens.has(s.token)) {
        bytes += s.sizeBytes ?? 0;
        if (s.type === 'video') videos += 1;
        else photos += 1;
      }
    }
    const kind: 'videos' | 'photos' | 'stories' | 'channel_videos' = isChannel
      ? 'channel_videos'
      : videos > 0 && photos === 0
        ? 'videos'
        : photos > 0 && videos === 0
          ? 'photos'
          : 'stories';
    return { bytes, videos, photos, kind };
  }, [isChannel, items, selectedTokens]);

  const toggleSelect = useCallback((token: string) => {
    setSelectedTokens((prev) => {
      const next = new Set(prev);
      if (next.has(token)) next.delete(token);
      else next.add(token);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback(() => {
    setSelectedTokens((prev) => {
      const allVisibleSelected =
        filteredItems.length > 0 && filteredItems.every((s) => prev.has(s.token));
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const s of filteredItems) next.delete(s.token);
      } else {
        for (const s of filteredItems) next.add(s.token);
      }
      return next;
    });
  }, [filteredItems]);

  const selectByType = useCallback(
    (type: 'all' | 'today' | 'video' | 'photo') => {
      if (type === 'all') {
        setSelectedTokens(new Set(items.map((s) => s.token)));
        setFilter('all');
        return;
      }
      if (type === 'today') {
        const matching = items.filter((s) => s.isActive);
        setSelectedTokens(new Set(matching.map((s) => s.token)));
        setFilter('today');
        return;
      }
      const matching = items.filter((s) => s.type === type);
      setSelectedTokens(new Set(matching.map((s) => s.token)));
      setFilter(type);
    },
    [items]
  );

  const handleDownloadSingle = useCallback(
    async (item: StoryItem) => {
      if (downloadingToken) return;

      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      setDownloadingToken(item.token);
      setSingleDownloadPercent(0);
      setDownloadBar({
        active: true,
        tone: 'active',
        title: isChannel ? 'Downloading channel video' : 'Downloading story file',
        message: item.filename,
        percent: 0,
        metaText: item.sizeBytes ? formatBytes(item.sizeBytes) : undefined,
      });

      try {
        const response = await fetch(`/api/media/download/${item.token}`, {
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(
            isChannel
              ? 'Could not download this video from the server.'
              : 'Could not download this story from the server.'
          );
        }

        const contentLengthHeader = response.headers.get('content-length');
        const totalBytes = contentLengthHeader
          ? Number.parseInt(contentLengthHeader, 10)
          : item.sizeBytes ?? 0;

        if (!response.body) {
          const blob = await response.blob();
          triggerBrowserDownload(blob, item.filename);
        } else {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let received = 0;
          let lastUiUpdate = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              const now = performance.now();
              if (now - lastUiUpdate >= 60 || (totalBytes > 0 && received >= totalBytes)) {
                lastUiUpdate = now;
                const pct = totalBytes > 0 ? Math.min(99, (received / totalBytes) * 100) : 50;
                setSingleDownloadPercent(pct);
                setDownloadBar({
                  active: true,
                  tone: 'active',
                  title: isChannel ? 'Downloading channel video' : 'Downloading story file',
                  message: item.filename,
                  percent: pct,
                  metaText:
                    totalBytes > 0
                      ? `${formatBytes(received)} / ${formatBytes(totalBytes)}`
                      : formatBytes(received),
                });
              }
            }
          }

          const blob = new Blob(chunks as BlobPart[], { type: item.mimeType });
          triggerBrowserDownload(blob, item.filename);
        }

        setSingleDownloadPercent(100);
        setDownloadBar({
          active: false,
          tone: 'complete',
          title: 'File downloaded',
          message: item.filename,
          percent: 100,
          metaText: item.sizeBytes ? formatBytes(item.sizeBytes) : undefined,
        });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          setDownloadBar({
            active: false,
            tone: 'error',
            title: 'Download cancelled',
            message: item.filename,
            percent: 0,
          });
        } else {
          setDownloadBar({
            active: false,
            tone: 'error',
            title: 'Download failed',
            message: err instanceof Error ? err.message : 'Unable to save file.',
            percent: 0,
          });
        }
      } finally {
        setDownloadingToken(null);
        setSingleDownloadPercent(null);
      }
    },
    [downloadingToken, isChannel]
  );

  const runZipArchiveDownload = useCallback(
    async (tokens: string[], label: 'videos' | 'photos' | 'stories' | 'channel_videos') => {
      if (zipBusy || tokens.length === 0 || !profile) return;

      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      const labelNoun =
        label === 'videos' || label === 'channel_videos'
          ? 'video'
          : label === 'photos'
            ? 'photo'
            : 'story';
      const labelPlural =
        label === 'videos' || label === 'channel_videos'
          ? 'videos'
          : label === 'photos'
            ? 'photos'
            : 'stories';
      const titlePrefix =
        label === 'channel_videos'
          ? 'videos ZIP'
          : label === 'stories'
            ? 'ZIP'
            : `${label} ZIP`;

      zipSourceRef.current?.close();
      setZipBusy(true);
      setDownloadBar({
        active: true,
        tone: 'active',
        title: `Preparing ${titlePrefix} archive`,
        message: `Queueing ${tokens.length} ${tokens.length === 1 ? labelNoun : labelPlural}…`,
        percent: 2,
        metaText: `0 / ${tokens.length} files`,
      });

      try {
        const createRes = await fetch('/api/zip/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: profile.username, tokens, label }),
          signal: controller.signal,
        });

        if (!createRes.ok) {
          const errData = await createRes.json().catch(() => ({}));
          throw new Error(errData?.error || 'Could not start batch ZIP archive.');
        }

        const { jobId, filename, totalFiles } = (await createRes.json()) as {
          jobId: string;
          filename: string;
          totalFiles: number;
        };

        const es = new EventSource(`/api/zip/progress/${jobId}`);
        zipSourceRef.current = es;
        es.onmessage = (evt) => {
          try {
            const state = JSON.parse(evt.data) as ZipProgressEvent;
            if (state.status === 'error') {
              es.close();
              setDownloadBar({
                active: false,
                tone: 'error',
                title: 'ZIP archive failed',
                message: state.error || 'Could not complete archive.',
                percent: state.percent,
              });
              return;
            }
            setDownloadBar({
              active: state.status !== 'complete',
              tone: state.status === 'complete' ? 'complete' : 'active',
              title: state.status === 'complete' ? 'ZIP archive ready' : 'Packing ZIP archive',
              message: state.currentFile || filename,
              percent: state.percent,
              metaText: `${state.completedFiles} / ${state.totalFiles} files · ${formatBytes(state.bytesPacked)}`,
            });
            if (state.status === 'complete') {
              es.close();
            }
          } catch {
            // Ignore malformed event
          }
        };

        const zipRes = await fetch(`/api/zip/download/${jobId}`, {
          signal: controller.signal,
        });

        if (!zipRes.ok) {
          throw new Error('Failed to stream ZIP archive from server.');
        }

        const blob = await zipRes.blob();
        triggerBrowserDownload(blob, filename);

        setDownloadBar({
          active: false,
          tone: 'complete',
          title: 'ZIP download complete',
          message: filename,
          percent: 100,
          metaText: `${totalFiles} ${totalFiles === 1 ? 'file' : 'files'} · ${formatBytes(blob.size)}`,
        });
      } catch (err: any) {
        zipSourceRef.current?.close();
        if (err?.name === 'AbortError') {
          setDownloadBar({
            active: false,
            tone: 'error',
            title: 'Archive cancelled',
            message: 'Stopped packing the ZIP file.',
            percent: 0,
          });
        } else {
          setDownloadBar({
            active: false,
            tone: 'error',
            title: 'ZIP archive failed',
            message: err instanceof Error ? err.message : 'Unable to create ZIP archive.',
            percent: 0,
          });
        }
      } finally {
        setZipBusy(false);
      }
    },
    [profile, zipBusy]
  );

  const handleBatchZipDownload = useCallback(() => {
    const tokens = items
      .filter((s) => selectedTokens.has(s.token))
      .map((s) => s.token);
    void runZipArchiveDownload(tokens, selectionSummary.kind);
  }, [items, runZipArchiveDownload, selectedTokens, selectionSummary.kind]);

  const handleDownloadTypeZip = useCallback(
    (type: 'video' | 'photo') => {
      const matching = items.filter((s) => s.type === type);
      if (matching.length === 0) return;
      setSelectedTokens(new Set(matching.map((s) => s.token)));
      setFilter(type);
      void runZipArchiveDownload(
        matching.map((s) => s.token),
        type === 'video' ? 'videos' : 'photos'
      );
    },
    [items, runZipArchiveDownload]
  );

  const handleCancelDownload = () => {
    downloadAbortRef.current?.abort();
    zipSourceRef.current?.close();
    setZipBusy(false);
    setDownloadingToken(null);
    setSingleDownloadPercent(null);
  };

  const previewIndex = useMemo(() => {
    if (!previewToken) return -1;
    return filteredItems.findIndex((s) => s.token === previewToken);
  }, [filteredItems, previewToken]);

  const previewItem = previewIndex >= 0 ? filteredItems[previewIndex] : null;
  const isScanning = scanBar?.active === true;

  const allSelected = items.length > 0 && selectedTokens.size === items.length;
  const todaySelected =
    counts.active > 0 &&
    selectedTokens.size === counts.active &&
    items.every((s) => (s.isActive ? selectedTokens.has(s.token) : !selectedTokens.has(s.token)));
  const onlyVideosSelected =
    counts.video > 0 &&
    selectedTokens.size === counts.video &&
    selectionSummary.kind === 'videos';
  const onlyPhotosSelected =
    counts.photo > 0 &&
    selectedTokens.size === counts.photo &&
    selectionSummary.kind === 'photos';

  const activeCls =
    'bg-[#E0F2FE] text-[#005F92] border-[#0077B6]/40 font-semibold';
  const inactiveCls =
    'bg-[#FFFFFF] text-[#475569] border-[#E4E7EC] hover:text-[#0F172A] hover:border-[#CBD5E1] font-medium';

  return (
    <div hidden={!active}>
      {/* Hero & Scanner Section */}
      <section id={isChannel ? 'channel-scanner' : 'scanner'} className="pt-10 pb-8 sm:pt-14 sm:pb-10">
        <div className="max-w-[700px]">
          <h1
            className="text-3xl sm:text-[42px] font-bold tracking-tight text-[#0F172A] leading-[1.12]"
            style={{ textWrap: 'balance' }}
          >
            {isChannel
              ? 'Save videos from any Telegram channel'
              : 'Scan and archive available Telegram stories'}
          </h1>
          <p className="text-[15px] sm:text-base text-[#475569] mt-3 leading-relaxed max-w-[60ch]">
            {isChannel
              ? 'Paste a Telegram channel invite link (https://t.me/+...), channel link, or @username to scan video posts, preview clips inline, and download individual files or a single ZIP archive.'
              : 'Enter a public Telegram username or profile link to check profile metadata, detect Today and pinned stories still available, and save individual files or a single ZIP archive.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-7 max-w-[720px]" noValidate>
          <label htmlFor={inputId} className="sr-only">
            {isChannel ? 'Telegram channel invite link or username' : 'Telegram username or profile link'}
          </label>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1 flex items-center bg-[#FFFFFF] border border-[#CBD5E1] focus-within:border-[#0077B6] focus-within:ring-2 focus-within:ring-[#0077B6]/15 rounded-xl transition-colors">
              <Search className="w-4 h-4 text-[#64748B] ml-4 shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                id={inputId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (inputError) setInputError(null);
                }}
                placeholder={
                  isChannel
                    ? 'https://t.me/+invitehash or @channel'
                    : '@username or https://t.me/username'
                }
                className="w-full px-3 py-3.5 text-sm sm:text-[15px] text-[#0F172A] placeholder:text-[#94A3B8] bg-transparent focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isScanning}
              className="px-6 py-3.5 text-sm font-medium text-white bg-[#0077B6] hover:bg-[#005F92] disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              {isScanning ? 'Scanning…' : isChannel ? 'Scan Channel' : 'Scan Profile'}
            </button>
          </div>

          {inputError ? (
            <p role="alert" className="text-xs text-[#DC2626] mt-2">
              {inputError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 mt-3 text-xs text-[#64748B]">
            <span>Try:</span>
            {exampleHandles.map((handle, idx) => (
              <span key={handle} className="inline-flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setQuery(`@${handle}`);
                    startScan(`@${handle}`);
                  }}
                  className="font-mono text-[#0077B6] hover:text-[#005F92] hover:underline cursor-pointer"
                >
                  @{handle}
                </button>
                {idx < exampleHandles.length - 1 ? <span aria-hidden="true">·</span> : null}
              </span>
            ))}

            {recentScans.length > 0 ? (
              <>
                <span className="mx-1 text-[#CBD5E1]" aria-hidden="true">|</span>
                <span>Recent:</span>
                {recentScans.slice(0, 3).map((item) => {
                  const isInvite =
                    Boolean(item.profileUrl?.includes('/+')) ||
                    item.username.startsWith('channel_') ||
                    item.username.startsWith('invite_');
                  const target = isInvite && item.profileUrl ? item.profileUrl : `@${item.username}`;
                  const label = isInvite ? item.displayName : `@${item.username}`;
                  return (
                    <button
                      key={item.profileUrl || item.username}
                      type="button"
                      onClick={() => {
                        setQuery(target);
                        startScan(target);
                      }}
                      className={`${isInvite ? 'font-medium' : 'font-mono'} text-[#475569] hover:text-[#0F172A] hover:underline cursor-pointer`}
                    >
                      {label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    clearRecentScans(storageKey);
                    setRecentScans([]);
                  }}
                  className="text-[#64748B] hover:text-[#0F172A] underline-offset-2 hover:underline ml-1 cursor-pointer"
                >
                  Clear
                </button>
              </>
            ) : null}
          </div>
        </form>
      </section>

      {/* Live Progress Panels */}
      {scanBar || downloadBar ? (
        <div className="space-y-3 mb-6">
          {scanBar ? (
            <ProgressPanel
              title={scanBar.title}
              message={scanBar.message}
              percent={scanBar.percent}
              metaText={scanBar.metaText}
              tone={scanBar.tone}
              onCancel={scanBar.active ? handleCancelScan : undefined}
              onDismiss={!scanBar.active ? () => setScanBar(null) : undefined}
            />
          ) : null}

          {downloadBar ? (
            <ProgressPanel
              title={downloadBar.title}
              message={downloadBar.message}
              percent={downloadBar.percent}
              metaText={downloadBar.metaText}
              tone={downloadBar.tone}
              onCancel={downloadBar.active ? handleCancelDownload : undefined}
              onDismiss={!downloadBar.active ? () => setDownloadBar(null) : undefined}
            />
          ) : null}
        </div>
      ) : null}

      {/* Profile / Channel Summary */}
      {profile && !profile.notFound ? (
        <div className="mb-6">
          <ProfileSummary
            profile={profile}
            todayCount={counts.active}
            allStoriesCount={items.length}
            allLabel={isChannel ? 'All videos' : 'All stories'}
            archivedCount={isChannel ? 0 : counts.archived}
            totalBytes={counts.totalBytes}
          />
        </div>
      ) : null}

      {/* Contextual Notice */}
      {notice ? (
        <section
          aria-label="Scan notice"
          className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-5 sm:p-6 mb-8"
        >
          <h2 className="text-base font-semibold text-[#0F172A]">{notice.title}</h2>
          <p className="text-sm text-[#475569] mt-1.5 max-w-[70ch] leading-relaxed">
            {notice.detail}
          </p>
        </section>
      ) : null}

      {/* Results Toolbar + Gallery */}
      {items.length > 0 ? (
        <section
          aria-label={isChannel ? 'Detected channel videos' : 'Detected stories'}
          className="mb-12"
        >
          {/* Toolbar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-[#E4E7EC]">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EAECEF] rounded-lg w-fit">
              {(isChannel
                ? ([
                    { id: 'all', label: `All videos (${items.length})` },
                    { id: 'today', label: `Today (${counts.active})` },
                  ] as { id: FilterKey; label: string }[])
                : ([
                    { id: 'all', label: `All stories (${items.length})` },
                    { id: 'today', label: `Today (${counts.active})` },
                    ...(counts.archived > 0
                      ? [{ id: 'archived' as FilterKey, label: `Archived (${counts.archived})` }]
                      : []),
                    { id: 'video', label: `Videos (${counts.video})` },
                    { id: 'photo', label: `Photos (${counts.photo})` },
                  ] as { id: FilterKey; label: string }[])
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                    filter === tab.id
                      ? 'bg-[#FFFFFF] text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="sr-only" htmlFor={`sort-${mode}`}>
                Sort items
              </label>
              <select
                id={`sort-${mode}`}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="px-3 py-2 text-xs font-medium text-[#0F172A] bg-[#FFFFFF] border border-[#E4E7EC] rounded-lg cursor-pointer"
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="largest">Largest first</option>
              </select>

              <div className="inline-flex items-center p-0.5 bg-[#EAECEF] rounded-lg">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'grid'
                      ? 'bg-[#FFFFFF] text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <Grid2x2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-[#FFFFFF] text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <List className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                disabled={zipBusy || selectedTokens.size === 0}
                onClick={handleBatchZipDownload}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0077B6] hover:bg-[#005F92] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed tabular-nums"
              >
                <Archive className="w-3.5 h-3.5" />
                {zipBusy
                  ? 'Packing ZIP…'
                  : isChannel
                    ? `Download Videos ZIP (${selectedTokens.size})`
                    : selectionSummary.kind === 'videos'
                      ? `Download Videos ZIP (${selectedTokens.size})`
                      : selectionSummary.kind === 'photos'
                        ? `Download Photos ZIP (${selectedTokens.size})`
                        : `Download ZIP (${selectedTokens.size})`}
              </button>
            </div>
          </div>

          {/* Highlighted quick selection strip */}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 text-xs text-[#64748B]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={allSelected}
                onClick={() => selectByType('all')}
                className={`px-2.5 py-1.5 rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                  allSelected ? activeCls : inactiveCls
                }`}
              >
                Select all
              </button>

              {isChannel ? (
                <button
                  type="button"
                  aria-pressed={todaySelected}
                  disabled={counts.active === 0}
                  onClick={() => selectByType('today')}
                  className={`px-2.5 py-1.5 rounded-md border transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums ${
                    todaySelected ? activeCls : inactiveCls
                  }`}
                >
                  Today only ({counts.active})
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    aria-pressed={onlyVideosSelected}
                    disabled={counts.video === 0}
                    onClick={() => selectByType('video')}
                    className={`px-2.5 py-1.5 rounded-md border transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums ${
                      onlyVideosSelected ? activeCls : inactiveCls
                    }`}
                  >
                    Videos only ({counts.video})
                  </button>
                  <button
                    type="button"
                    aria-pressed={onlyPhotosSelected}
                    disabled={counts.photo === 0}
                    onClick={() => selectByType('photo')}
                    className={`px-2.5 py-1.5 rounded-md border transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums ${
                      onlyPhotosSelected ? activeCls : inactiveCls
                    }`}
                  >
                    Photos only ({counts.photo})
                  </button>
                </>
              )}

              {filter !== 'all' && filteredItems.length > 0 ? (
                <button
                  type="button"
                  onClick={toggleAllVisible}
                  className="px-1.5 py-1 text-[#475569] hover:text-[#0F172A] cursor-pointer whitespace-nowrap"
                >
                  {filteredItems.every((s) => selectedTokens.has(s.token))
                    ? 'Deselect visible'
                    : 'Select visible'}
                </button>
              ) : null}
              {selectedTokens.size > 0 ? (
                <button
                  type="button"
                  onClick={() => setSelectedTokens(new Set())}
                  className="px-1.5 py-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer whitespace-nowrap"
                >
                  Clear
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {!isChannel && counts.video > 0 ? (
                <button
                  type="button"
                  disabled={zipBusy}
                  onClick={() => handleDownloadTypeZip('video')}
                  className="font-medium text-[#0077B6] hover:text-[#005F92] hover:underline disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums"
                >
                  Save videos ZIP ({counts.video})
                </button>
              ) : null}
              {!isChannel && counts.photo > 0 ? (
                <button
                  type="button"
                  disabled={zipBusy}
                  onClick={() => handleDownloadTypeZip('photo')}
                  className="font-medium text-[#0077B6] hover:text-[#005F92] hover:underline disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums"
                >
                  Save photos ZIP ({counts.photo})
                </button>
              ) : null}
              <span className="font-mono tabular-nums text-[#475569] whitespace-nowrap">
                {selectedTokens.size} selected
                {selectionSummary.bytes > 0 ? ` · ${formatBytes(selectionSummary.bytes)}` : ''}
              </span>
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-10 text-center">
              <p className="text-sm text-[#475569]">
                {filter === 'today'
                  ? isChannel
                    ? 'No videos were posted in this channel in the last 24 hours.'
                    : 'No stories are currently posted live on this profile right now.'
                  : isChannel
                    ? 'No videos match this filter.'
                    : 'No stories match this filter. Switch back to All stories to view every detected story.'}
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-4 px-4 py-2 text-xs font-medium text-[#0077B6] border border-[#BAE6FD] rounded-lg hover:bg-[#F0F9FF] transition-colors cursor-pointer"
              >
                {isChannel ? 'Show all videos' : 'Show all stories'}
              </button>
            </div>
          ) : groupedSections ? (
            <div className="space-y-9">
              {groupedSections.map((section) => (
                <div key={section.id}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3.5 pb-2 border-b border-[#E4E7EC]">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <h3 className="text-base font-semibold text-[#0F172A]">
                        {section.title}
                      </h3>
                      <span className="text-xs text-[#64748B]">
                        {section.subtitle}
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[#64748B]">
                      {section.items.length} {section.items.length === 1 ? noun : nounPlural}
                    </span>
                  </div>

                  {viewMode === 'grid' ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                      {section.items.map((item) => (
                        <StoryCard
                          key={item.token}
                          story={item}
                          itemNoun={noun}
                          selected={selectedTokens.has(item.token)}
                          downloading={downloadingToken === item.token}
                          onToggleSelect={toggleSelect}
                          onPreview={(s) => setPreviewToken(s.token)}
                          onDownload={handleDownloadSingle}
                        />
                      ))}
                    </div>
                  ) : (
                    <StoryTable
                      stories={section.items}
                      itemNoun={noun}
                      selectedTokens={selectedTokens}
                      downloadingToken={downloadingToken}
                      onToggleSelect={toggleSelect}
                      onToggleAllVisible={() => {
                        setSelectedTokens((prev) => {
                          const allSecSelected = section.items.every((s) => prev.has(s.token));
                          const next = new Set(prev);
                          for (const s of section.items) {
                            if (allSecSelected) next.delete(s.token);
                            else next.add(s.token);
                          }
                          return next;
                        });
                      }}
                      onPreview={(s) => setPreviewToken(s.token)}
                      onDownload={handleDownloadSingle}
                    />
                  )}
                </div>
              ))}
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {filteredItems.map((item) => (
                <StoryCard
                  key={item.token}
                  story={item}
                  itemNoun={noun}
                  selected={selectedTokens.has(item.token)}
                  downloading={downloadingToken === item.token}
                  onToggleSelect={toggleSelect}
                  onPreview={(s) => setPreviewToken(s.token)}
                  onDownload={handleDownloadSingle}
                />
              ))}
            </div>
          ) : (
            <StoryTable
              stories={filteredItems}
              itemNoun={noun}
              selectedTokens={selectedTokens}
              downloadingToken={downloadingToken}
              onToggleSelect={toggleSelect}
              onToggleAllVisible={toggleAllVisible}
              onPreview={(s) => setPreviewToken(s.token)}
              onDownload={handleDownloadSingle}
            />
          )}
        </section>
      ) : null}

      {previewItem ? (
        <StoryLightbox
          story={previewItem}
          itemLabel={isChannel ? 'Video' : 'Story'}
          externalLinkLabel={isChannel ? 'Open post on Telegram' : 'Open story on Telegram'}
          hasPrev={previewIndex > 0}
          hasNext={previewIndex < filteredItems.length - 1}
          downloading={downloadingToken === previewItem.token}
          downloadPercent={
            downloadingToken === previewItem.token ? singleDownloadPercent : null
          }
          onClose={() => setPreviewToken(null)}
          onPrev={() => {
            if (previewIndex > 0) setPreviewToken(filteredItems[previewIndex - 1].token);
          }}
          onNext={() => {
            if (previewIndex < filteredItems.length - 1) {
              setPreviewToken(filteredItems[previewIndex + 1].token);
            }
          }}
          onDownload={handleDownloadSingle}
        />
      ) : null}
    </div>
  );
}
