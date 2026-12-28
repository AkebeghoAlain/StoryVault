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
import { ProfileSummary } from './components/ProfileSummary.tsx';
import { ProgressPanel } from './components/ProgressPanel.tsx';
import { SetupGuide } from './components/SetupGuide.tsx';
import { StoryCard } from './components/StoryCard.tsx';
import { StoryLightbox } from './components/StoryLightbox.tsx';
import { StoryTable } from './components/StoryTable.tsx';
import { TopBar } from './components/TopBar.tsx';
import {
  clearRecentScans,
  formatBytes,
  loadRecentScans,
  saveRecentScan,
  triggerBrowserDownload,
} from './lib/format.ts';
import type {
  CapabilitiesResponse,
  RecentScanEntry,
  ScanProgressEvent,
  StoryItem,
  TelegramProfile,
  ZipProgressEvent,
} from './shared/types.ts';

type FilterKey = 'all' | 'active' | 'pinned' | 'archived' | 'video' | 'photo';
type SortKey = 'newest' | 'oldest' | 'largest';
type ViewMode = 'grid' | 'list';

interface ScanBarState {
  active: boolean;
  tone: 'active' | 'complete' | 'error';
  title: string;
  message: string;
  percent: number;
  metaText?: string;
}

interface DownloadBarState {
  active: boolean;
  tone: 'active' | 'complete' | 'error';
  title: string;
  message: string;
  percent: number;
  metaText?: string;
}

const EXAMPLE_HANDLES = ['durov', 'telegram', 'fragment'];

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null);
  const scanSourceRef = useRef<EventSource | null>(null);
  const zipSourceRef = useRef<EventSource | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState('');
  const [mtprotoConfigured, setMtprotoConfigured] = useState<boolean | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);

  const [scanBar, setScanBar] = useState<ScanBarState | null>(null);
  const [downloadBar, setDownloadBar] = useState<DownloadBarState | null>(null);

  const [profile, setProfile] = useState<TelegramProfile | null>(null);
  const [stories, setStories] = useState<StoryItem[]>([]);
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

  // Load capabilities and recent scans on mount
  useEffect(() => {
    setRecentScans(loadRecentScans());
    fetch('/api/capabilities')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: CapabilitiesResponse | null) => {
        if (data && typeof data.mtprotoConfigured === 'boolean') {
          setMtprotoConfigured(data.mtprotoConfigured);
        }
      })
      .catch(() => {
        // Keep null if unavailable
      });

    return () => {
      scanSourceRef.current?.close();
      zipSourceRef.current?.close();
      downloadAbortRef.current?.abort();
    };
  }, []);

  const stopActiveScan = useCallback(() => {
    if (scanSourceRef.current) {
      scanSourceRef.current.close();
      scanSourceRef.current = null;
    }
  }, []);

  const handleCancelScan = useCallback(() => {
    stopActiveScan();
    setScanBar({
      active: false,
      tone: 'error',
      title: 'Scan cancelled',
      message: 'Stopped before finishing profile scan.',
      percent: 0,
    });
  }, [stopActiveScan]);

  const startScan = useCallback(
    (rawTarget: string) => {
      const cleaned = rawTarget.trim();
      if (!cleaned) {
        setInputError('Enter a Telegram username (for example @durov) or a t.me profile link.');
        inputRef.current?.focus();
        return;
      }

      setInputError(null);
      stopActiveScan();
      setNotice(null);
      setProfile(null);
      setStories([]);
      setSelectedTokens(new Set());
      setPreviewToken(null);
      setFilter('all');

      setScanBar({
        active: true,
        tone: 'active',
        title: 'Scanning Telegram profile',
        message: `Connecting to scan ${cleaned}…`,
        percent: 5,
      });

      const url = `/api/scan/stream?input=${encodeURIComponent(cleaned)}`;
      const es = new EventSource(url);
      scanSourceRef.current = es;

      es.onmessage = (event) => {
        let payload: ScanProgressEvent;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }

        if (typeof payload.mtprotoConfigured === 'boolean') {
          setMtprotoConfigured(payload.mtprotoConfigured);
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
            message: payload.error || payload.message || 'Unable to scan this profile.',
            percent: 0,
          });
          return;
        }

        if (payload.stage === 'complete') {
          stopActiveScan();
          const foundStories = Array.isArray(payload.stories) ? payload.stories : [];
          setStories(foundStories);
          setNotice(payload.notice ?? null);

          if (foundStories.length > 0) {
            setSelectedTokens(new Set(foundStories.map((s) => s.token)));
          }

          if (payload.profile && !payload.profile.notFound) {
            const updatedRecent = saveRecentScan({
              username: payload.profile.username,
              displayName: payload.profile.displayName,
              accountType: payload.profile.accountType,
              storyCount: foundStories.length,
              scannedAt: new Date().toISOString(),
            });
            setRecentScans(updatedRecent);
          }

          setScanBar({
            active: false,
            tone: 'complete',
            title: foundStories.length > 0 ? 'Scan complete' : 'Profile loaded',
            message: payload.message,
            percent: 100,
            metaText:
              foundStories.length > 0
                ? `${foundStories.length} ${foundStories.length === 1 ? 'story' : 'stories'}`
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
          title: 'Scanning Telegram profile',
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
    [stopActiveScan]
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    startScan(query);
  };

  const handleNewScan = () => {
    stopActiveScan();
    setQuery('');
    setInputError(null);
    setScanBar(null);
    setProfile(null);
    setStories([]);
    setNotice(null);
    setSelectedTokens(new Set());
    setPreviewToken(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => inputRef.current?.focus(), 120);
  };

  const filteredStories = useMemo(() => {
    const filtered = stories.filter((story) => {
      if (filter === 'active') return story.isActive;
      if (filter === 'pinned') return story.isPinned;
      if (filter === 'archived') return Boolean(story.isArchived);
      if (filter === 'video') return story.type === 'video';
      if (filter === 'photo') return story.type === 'photo';
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'oldest') {
        return new Date(a.postedAt).getTime() - new Date(b.postedAt).getTime();
      }
      if (sortBy === 'largest') {
        return (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0);
      }
      return new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime();
    });
  }, [filter, sortBy, stories]);

  const counts = useMemo(() => {
    let active = 0;
    let pinned = 0;
    let archived = 0;
    let video = 0;
    let photo = 0;
    let videoBytes = 0;
    let photoBytes = 0;
    let totalBytes = 0;
    for (const s of stories) {
      if (s.isActive) active += 1;
      if (s.isPinned) pinned += 1;
      if (s.isArchived) archived += 1;
      const sz = s.sizeBytes ?? 0;
      if (s.type === 'video') {
        video += 1;
        videoBytes += sz;
      }
      if (s.type === 'photo') {
        photo += 1;
        photoBytes += sz;
      }
      totalBytes += sz;
    }
    return { active, pinned, archived, video, photo, videoBytes, photoBytes, totalBytes };
  }, [stories]);

  const selectionSummary = useMemo(() => {
    let bytes = 0;
    let videos = 0;
    let photos = 0;
    for (const s of stories) {
      if (selectedTokens.has(s.token)) {
        bytes += s.sizeBytes ?? 0;
        if (s.type === 'video') videos += 1;
        else photos += 1;
      }
    }
    const kind: 'videos' | 'photos' | 'stories' =
      videos > 0 && photos === 0 ? 'videos' : photos > 0 && videos === 0 ? 'photos' : 'stories';
    return { bytes, videos, photos, kind };
  }, [selectedTokens, stories]);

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
        filteredStories.length > 0 && filteredStories.every((s) => prev.has(s.token));
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const s of filteredStories) next.delete(s.token);
      } else {
        for (const s of filteredStories) next.add(s.token);
      }
      return next;
    });
  }, [filteredStories]);

  const selectByType = useCallback(
    (type: 'all' | 'video' | 'photo') => {
      if (type === 'all') {
        setSelectedTokens(new Set(stories.map((s) => s.token)));
        setFilter('all');
        return;
      }
      const matching = stories.filter((s) => s.type === type);
      setSelectedTokens(new Set(matching.map((s) => s.token)));
      setFilter(type);
    },
    [stories]
  );

  const handleDownloadSingle = useCallback(async (story: StoryItem) => {
    if (downloadingToken) return;

    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setDownloadingToken(story.token);
    setSingleDownloadPercent(0);
    setDownloadBar({
      active: true,
      tone: 'active',
      title: 'Downloading story file',
      message: story.filename,
      percent: 0,
      metaText: story.sizeBytes ? formatBytes(story.sizeBytes) : undefined,
    });

    try {
      const response = await fetch(`/api/media/download/${story.token}`, {
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error('Could not download this story from the server.');
      }

      const contentLengthHeader = response.headers.get('content-length');
      const totalBytes = contentLengthHeader
        ? Number.parseInt(contentLengthHeader, 10)
        : story.sizeBytes ?? 0;

      if (!response.body) {
        const blob = await response.blob();
        triggerBrowserDownload(blob, story.filename);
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
                title: 'Downloading story file',
                message: story.filename,
                percent: pct,
                metaText:
                  totalBytes > 0
                    ? `${formatBytes(received)} / ${formatBytes(totalBytes)}`
                    : formatBytes(received),
              });
            }
          }
        }

        const blob = new Blob(chunks as BlobPart[], { type: story.mimeType });
        triggerBrowserDownload(blob, story.filename);
      }

      setSingleDownloadPercent(100);
      setDownloadBar({
        active: false,
        tone: 'complete',
        title: 'File downloaded',
        message: story.filename,
        percent: 100,
        metaText: story.sizeBytes ? formatBytes(story.sizeBytes) : undefined,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setDownloadBar({
          active: false,
          tone: 'error',
          title: 'Download cancelled',
          message: story.filename,
          percent: 0,
        });
      } else {
        setDownloadBar({
          active: false,
          tone: 'error',
          title: 'Download failed',
          message: err instanceof Error ? err.message : 'Unable to save story file.',
          percent: 0,
        });
      }
    } finally {
      setDownloadingToken(null);
      setSingleDownloadPercent(null);
    }
  }, [downloadingToken]);

  const runZipArchiveDownload = useCallback(
    async (tokens: string[], label: 'videos' | 'photos' | 'stories') => {
      if (zipBusy || tokens.length === 0 || !profile) return;

      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      const labelNoun =
        label === 'videos' ? 'video' : label === 'photos' ? 'photo' : 'story';
      const labelPlural =
        label === 'videos' ? 'videos' : label === 'photos' ? 'photos' : 'stories';

      zipSourceRef.current?.close();
      setZipBusy(true);
      setDownloadBar({
        active: true,
        tone: 'active',
        title: `Preparing ${label === 'stories' ? 'ZIP' : `${label} ZIP`} archive`,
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

      // Subscribe to server-side ZIP packing progress via SSE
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
    const tokens = stories
      .filter((s) => selectedTokens.has(s.token))
      .map((s) => s.token);
    void runZipArchiveDownload(tokens, selectionSummary.kind);
  }, [runZipArchiveDownload, selectedTokens, selectionSummary.kind, stories]);

  const handleDownloadTypeZip = useCallback(
    (type: 'video' | 'photo') => {
      const matching = stories.filter((s) => s.type === type);
      if (matching.length === 0) return;
      setSelectedTokens(new Set(matching.map((s) => s.token)));
      setFilter(type);
      void runZipArchiveDownload(
        matching.map((s) => s.token),
        type === 'video' ? 'videos' : 'photos'
      );
    },
    [runZipArchiveDownload, stories]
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
    return filteredStories.findIndex((s) => s.token === previewToken);
  }, [filteredStories, previewToken]);

  const previewStory = previewIndex >= 0 ? filteredStories[previewIndex] : null;

  const isScanning = scanBar?.active === true;

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA]">
      <TopBar onNewScan={handleNewScan} />

      <main className="flex-1 w-full max-w-[1160px] mx-auto px-4 sm:px-6">
        {/* Hero & Scanner Section */}
        <section id="scanner" className="pt-12 pb-8 sm:pt-16 sm:pb-10">
          <div className="max-w-[700px]">
            <h1
              className="text-3xl sm:text-[42px] font-bold tracking-tight text-[#0F172A] leading-[1.12]"
              style={{ textWrap: 'balance' }}
            >
              Scan and archive available Telegram stories
            </h1>
            <p className="text-[15px] sm:text-base text-[#475569] mt-3 leading-relaxed max-w-[60ch]">
              Enter a public Telegram username or profile link to check profile metadata, detect
              active and pinned stories still available, and save individual files or a single ZIP
              archive.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-7 max-w-[720px]" noValidate>
            <label htmlFor="tg-username" className="sr-only">
              Telegram username or profile link
            </label>
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1 flex items-center bg-[#FFFFFF] border border-[#CBD5E1] focus-within:border-[#0077B6] focus-within:ring-2 focus-within:ring-[#0077B6]/15 rounded-xl transition-colors">
                <Search className="w-4 h-4 text-[#64748B] ml-4 shrink-0" aria-hidden="true" />
                <input
                  ref={inputRef}
                  id="tg-username"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    if (inputError) setInputError(null);
                  }}
                  placeholder="@username or https://t.me/username"
                  className="w-full px-3 py-3.5 text-sm sm:text-[15px] text-[#0F172A] placeholder:text-[#94A3B8] bg-transparent focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isScanning}
                className="px-6 py-3.5 text-sm font-medium text-white bg-[#0077B6] hover:bg-[#005F92] disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                {isScanning ? 'Scanning…' : 'Scan Profile'}
              </button>
            </div>

            {inputError ? (
              <p role="alert" className="text-xs text-[#DC2626] mt-2">
                {inputError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 mt-3 text-xs text-[#64748B]">
              <span>Try:</span>
              {EXAMPLE_HANDLES.map((handle, idx) => (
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
                  {idx < EXAMPLE_HANDLES.length - 1 ? <span aria-hidden="true">·</span> : null}
                </span>
              ))}

              {recentScans.length > 0 ? (
                <>
                  <span className="mx-1 text-[#CBD5E1]" aria-hidden="true">|</span>
                  <span>Recent:</span>
                  {recentScans.slice(0, 3).map((item) => (
                    <button
                      key={item.username}
                      type="button"
                      onClick={() => {
                        setQuery(`@${item.username}`);
                        startScan(`@${item.username}`);
                      }}
                      className="font-mono text-[#475569] hover:text-[#0F172A] hover:underline cursor-pointer"
                    >
                      @{item.username}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      clearRecentScans();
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
        {(scanBar || downloadBar) ? (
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

        {/* Profile Summary */}
        {profile && !profile.notFound ? (
          <div className="mb-6">
            <ProfileSummary
              profile={profile}
              activeCount={counts.active}
              pinnedCount={counts.pinned}
              archivedCount={counts.archived}
              totalBytes={counts.totalBytes}
            />
          </div>
        ) : null}

        {/* Contextual Notice (unconfigured MTProto / no stories / not found / rate limited) */}
        {notice ? (
          <section
            aria-label="Scan notice"
            className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-5 sm:p-6 mb-8"
          >
            <h2 className="text-base font-semibold text-[#0F172A]">{notice.title}</h2>
            <p className="text-sm text-[#475569] mt-1.5 max-w-[70ch] leading-relaxed">
              {notice.detail}
            </p>
            {notice.code === 'MTPROTO_NOT_CONFIGURED' || notice.code === 'MTPROTO_AUTH_ERROR' ? (
              <div className="mt-4">
                <a
                  href="#setup-guide"
                  className="inline-flex items-center px-4 py-2 text-xs font-medium text-[#0077B6] bg-[#E0F2FE]/60 hover:bg-[#E0F2FE] rounded-lg transition-colors whitespace-nowrap"
                >
                  View Setup Guide
                </a>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Story Archive Results Toolbar + Gallery */}
        {stories.length > 0 ? (
          <section aria-label="Detected stories" className="mb-12">
            {/* Toolbar */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-[#E4E7EC]">
              {/* Filter segmented tabs */}
              <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EAECEF] rounded-lg w-fit">
                {(
                  [
                    { id: 'all', label: `All (${stories.length})` },
                    { id: 'active', label: `Active (${counts.active})` },
                    { id: 'pinned', label: `Pinned (${counts.pinned})` },
                    ...(counts.archived > 0
                      ? [{ id: 'archived' as FilterKey, label: `Archived (${counts.archived})` }]
                      : []),
                    { id: 'video', label: `Videos (${counts.video})` },
                    { id: 'photo', label: `Photos (${counts.photo})` },
                  ] as { id: FilterKey; label: string }[]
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

              {/* Sort + View Toggle + Batch Action */}
              <div className="flex flex-wrap items-center gap-3">
                <label className="sr-only" htmlFor="sort-stories">
                  Sort stories
                </label>
                <select
                  id="sort-stories"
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
                    : selectionSummary.kind === 'videos'
                      ? `Download Videos ZIP (${selectedTokens.size})`
                      : selectionSummary.kind === 'photos'
                        ? `Download Photos ZIP (${selectedTokens.size})`
                        : `Download ZIP (${selectedTokens.size})`}
                </button>
              </div>
            </div>

            {/* Quick selection & media-type download strip */}
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 text-xs text-[#64748B]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <button
                  type="button"
                  onClick={() => selectByType('all')}
                  className="font-medium text-[#0077B6] hover:text-[#005F92] cursor-pointer whitespace-nowrap"
                >
                  Select all
                </button>
                <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                <button
                  type="button"
                  disabled={counts.video === 0}
                  onClick={() => selectByType('video')}
                  className="font-medium text-[#475569] hover:text-[#0F172A] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums"
                >
                  Videos only ({counts.video})
                </button>
                <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                <button
                  type="button"
                  disabled={counts.photo === 0}
                  onClick={() => selectByType('photo')}
                  className="font-medium text-[#475569] hover:text-[#0F172A] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums"
                >
                  Photos only ({counts.photo})
                </button>
                {filter !== 'all' && filteredStories.length > 0 ? (
                  <>
                    <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                    <button
                      type="button"
                      onClick={toggleAllVisible}
                      className="text-[#475569] hover:text-[#0F172A] cursor-pointer whitespace-nowrap"
                    >
                      {filteredStories.every((s) => selectedTokens.has(s.token))
                        ? 'Deselect visible'
                        : 'Select visible'}
                    </button>
                  </>
                ) : null}
                {selectedTokens.size > 0 ? (
                  <>
                    <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTokens(new Set())}
                      className="hover:text-[#0F172A] cursor-pointer whitespace-nowrap"
                    >
                      Clear
                    </button>
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {counts.video > 0 ? (
                  <button
                    type="button"
                    disabled={zipBusy}
                    onClick={() => handleDownloadTypeZip('video')}
                    className="font-medium text-[#0077B6] hover:text-[#005F92] hover:underline disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap tabular-nums"
                  >
                    Save videos ZIP ({counts.video})
                  </button>
                ) : null}
                {counts.photo > 0 ? (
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

            {filteredStories.length === 0 ? (
              <div className="bg-[#FFFFFF] border border-[#E4E7EC] rounded-xl p-10 text-center">
                <p className="text-sm text-[#475569]">
                  No stories match this filter. Switch back to All to view every detected story.
                </p>
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="mt-4 px-4 py-2 text-xs font-medium text-[#0077B6] border border-[#BAE6FD] rounded-lg hover:bg-[#F0F9FF] transition-colors cursor-pointer"
                >
                  Show all stories
                </button>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {filteredStories.map((story) => (
                  <StoryCard
                    key={story.token}
                    story={story}
                    selected={selectedTokens.has(story.token)}
                    downloading={downloadingToken === story.token}
                    onToggleSelect={toggleSelect}
                    onPreview={(s) => setPreviewToken(s.token)}
                    onDownload={handleDownloadSingle}
                  />
                ))}
              </div>
            ) : (
              <StoryTable
                stories={filteredStories}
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

        {/* How It Works */}
        <section id="how-it-works" className="py-12 border-t border-[#E4E7EC]">
          <h2 className="text-2xl font-semibold text-[#0F172A] tracking-tight">
            How It Works
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mt-6">
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">01.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Enter a username or link
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Paste a Telegram handle like <span className="font-mono text-[13px]">@durov</span>,
                a profile URL, or a direct story link. Input is validated and checked against
                Telegram&apos;s public profile page.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">02.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Scan active and pinned stories
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Using Telegram&apos;s official MTProto API, the scanner inspects current 24-hour
                stories and paginates through every pinned story still saved on the profile.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">03.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Download single files or ZIP
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Preview high-resolution photos and videos in the gallery, save individual items, or
                select multiple stories to stream them into a single organized ZIP archive.
              </p>
            </div>
          </div>
        </section>

        {/* Server Setup Guide */}
        <SetupGuide mtprotoConfigured={mtprotoConfigured} />
      </main>

      <footer className="border-t border-[#E4E7EC] bg-[#FFFFFF]">
        <div className="max-w-[1160px] mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-[#64748B]">
          <span>StoryVault · Public Telegram story archival utility</span>
          <span>Only accesses stories currently available on the target profile</span>
        </div>
      </footer>

      {previewStory ? (
        <StoryLightbox
          story={previewStory}
          hasPrev={previewIndex > 0}
          hasNext={previewIndex < filteredStories.length - 1}
          downloading={downloadingToken === previewStory.token}
          downloadPercent={
            downloadingToken === previewStory.token ? singleDownloadPercent : null
          }
          onClose={() => setPreviewToken(null)}
          onPrev={() => {
            if (previewIndex > 0) setPreviewToken(filteredStories[previewIndex - 1].token);
          }}
          onNext={() => {
            if (previewIndex < filteredStories.length - 1) {
              setPreviewToken(filteredStories[previewIndex + 1].token);
            }
          }}
          onDownload={handleDownloadSingle}
        />
      ) : null}
    </div>
  );
}
