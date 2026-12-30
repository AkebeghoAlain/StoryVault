import { useState } from 'react';
import { MediaArchiveWorkspace } from './components/MediaArchiveWorkspace.tsx';
import { TopBar, type WorkspaceTab } from './components/TopBar.tsx';

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('stories');
  const [resetSignal, setResetSignal] = useState(0);

  const handleNewScan = () => {
    setResetSignal((prev) => prev + 1);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onNewScan={handleNewScan}
      />

      {/* Compact mobile tab switcher */}
      <div className="md:hidden border-b border-[#E4E7EC] bg-[#FFFFFF]">
        <div className="max-w-[1160px] mx-auto px-4 py-2 flex items-center gap-1">
          <button
            type="button"
            aria-current={activeTab === 'stories' ? 'page' : undefined}
            onClick={() => setActiveTab('stories')}
            className={`flex-1 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'stories'
                ? 'bg-[#E0F2FE] text-[#005F92] font-semibold'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Story Saver
          </button>
          <button
            type="button"
            aria-current={activeTab === 'channel_videos' ? 'page' : undefined}
            onClick={() => setActiveTab('channel_videos')}
            className={`flex-1 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'channel_videos'
                ? 'bg-[#E0F2FE] text-[#005F92] font-semibold'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Channel Media
          </button>
        </div>
      </div>

      <main className="flex-1 w-full max-w-[1160px] mx-auto px-4 sm:px-6">
        <MediaArchiveWorkspace
          mode="stories"
          active={activeTab === 'stories'}
          resetSignal={resetSignal}
        />
        <MediaArchiveWorkspace
          mode="channel_videos"
          active={activeTab === 'channel_videos'}
          resetSignal={resetSignal}
        />

        {/* How It Works */}
        <section id="how-it-works" className="py-12 border-t border-[#E4E7EC]">
          <h2 className="text-2xl font-semibold text-[#0F172A] tracking-tight">
            How It Works
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mt-6">
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">01.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Choose Story Saver or Channel Media
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Switch between the two tabs to archive profile stories or scan photos and videos from
                any Telegram channel using an invite link, handle, or <span className="font-mono text-[13px]">t.me</span> link.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">02.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Filter Today or full history
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Results are grouped automatically into Today and full history, with highlighted
                selection controls to pick all items, videos only, or photos only.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#64748B] tabular-nums">03.</p>
              <h3 className="text-base font-semibold text-[#0F172A] mt-2">
                Download single files or ZIP
              </h3>
              <p className="text-sm text-[#475569] mt-1.5 leading-relaxed">
                Preview high-resolution photos and videos in the gallery, save individual items, or
                select multiple files to stream them into a single organized ZIP archive.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4E7EC] bg-[#FFFFFF]">
        <div className="max-w-[1160px] mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-[#64748B]">
          <span>StoryVault · Telegram Story Saver &amp; Channel Media Archiver</span>
          <span>Only accesses stories, photos, and videos currently available on Telegram</span>
        </div>
      </footer>
    </div>
  );
}
