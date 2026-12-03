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
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
        <button
          type="button"
          onClick={onNewAnalysis}
          className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white cursor-pointer"
        >
          GrantMatch
        </button>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onNewAnalysis}
            className="inline-flex min-h-9 items-center justify-center rounded-md border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-sm font-medium text-slate-200 transition-colors duration-150 hover:bg-slate-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Start Over
          </button>
        </div>
      </div>
    </header>
  );
}
