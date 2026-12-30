export type WorkspaceTab = 'stories' | 'channel_videos';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onNewScan: () => void;
}

export function TopBar({ activeTab, onSelectTab, onNewScan }: TopBarProps) {
  const tabClass = (tab: WorkspaceTab) =>
    `relative py-5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
      activeTab === tab
        ? 'text-[#0077B6] font-semibold after:absolute after:bottom-0 after:inset-x-0 after:h-[2px] after:bg-[#0077B6]'
        : 'text-[#475569] hover:text-[#0F172A] font-medium'
    }`;

  return (
    <header className="sticky top-0 z-30 bg-[#FFFFFF]/95 backdrop-blur-sm border-b border-[#E4E7EC]">
      <div className="max-w-[1160px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => onSelectTab('stories')}
          className="font-display text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
        >
          StoryVault
        </button>

        <nav
          aria-label="Primary sections"
          className="hidden md:flex items-center gap-7 text-sm"
        >
          <button
            type="button"
            aria-current={activeTab === 'stories' ? 'page' : undefined}
            onClick={() => onSelectTab('stories')}
            className={tabClass('stories')}
          >
            Story Saver
          </button>
          <button
            type="button"
            aria-current={activeTab === 'channel_videos' ? 'page' : undefined}
            onClick={() => onSelectTab('channel_videos')}
            className={tabClass('channel_videos')}
          >
            Channel Videos
          </button>
          <a
            href="#how-it-works"
            className="text-[#475569] hover:text-[#0F172A] font-medium transition-colors whitespace-nowrap shrink-0"
          >
            How It Works
          </a>
        </nav>

        <button
          type="button"
          onClick={onNewScan}
          className="px-4 py-2 text-sm font-medium text-white bg-[#0077B6] hover:bg-[#005F92] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          New Scan
        </button>
      </div>
    </header>
  );
}
