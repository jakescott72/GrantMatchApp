interface HeaderProps {
  onNewAnalysis: () => void;
  onOpenScorecard: () => void;
  hasSessionData: boolean;
  hasAnalyzed: boolean;
  hasShortlist: boolean;
}

export function Header({
  onNewAnalysis,
}: HeaderProps) {
  return (
    <header className="border-b border-slate-800 bg-slate-900 text-white">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-6 px-6 py-4">
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={onNewAnalysis}
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white cursor-pointer"
          >
            GrantMatch
          </button>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onNewAnalysis}
            className="inline-flex min-h-9 items-center justify-center rounded-md border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs sm:text-sm font-medium text-slate-200 transition-colors duration-150 hover:bg-slate-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Start Over
          </button>
        </div>
      </div>
    </header>
  );
}
