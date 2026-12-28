interface TopBarProps {
  onNewScan: () => void;
}

export function TopBar({ onNewScan }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#FFFFFF]/95 backdrop-blur-sm border-b border-[#E4E7EC]">
      <div className="max-w-[1160px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        <a
          href="#scanner"
          className="font-display text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0"
        >
          StoryVault
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#475569]">
          <a
            href="#scanner"
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Scanner
          </a>
          <a
            href="#how-it-works"
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            How It Works
          </a>
          <a
            href="#setup-guide"
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Setup Guide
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
