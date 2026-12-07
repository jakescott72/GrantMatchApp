import { RefreshCw } from 'lucide-react';

export interface RefreshStatusState {
  kind: 'success' | 'error';
  message: string;
}

interface HeaderProps {
  onNewAnalysis: () => void;
  onOpenScorecard: () => void;
  onRefreshGrants: () => void;
  isRefreshingGrants: boolean;
  refreshStatus: RefreshStatusState | null;
  hasSessionData: boolean;
  hasAnalyzed: boolean;
  hasShortlist: boolean;
}

export function Header({
  onNewAnalysis,
  onRefreshGrants,
  isRefreshingGrants,
  refreshStatus,
}: HeaderProps) {
  return (
    <header className="border-b border-slate-800 bg-slate-900 text-white">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={onNewAnalysis}
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white cursor-pointer"
          >
            GrantMatch
          </button>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          {refreshStatus && (
            <span
              role="status"
              aria-live="polite"
              className={`hidden sm:inline text-xs font-medium whitespace-nowrap ${
                refreshStatus.kind === 'error' ? 'text-rose-300' : 'text-emerald-300'
              }`}
            >
              {refreshStatus.message}
            </span>
          )}

          <button
            type="button"
            onClick={onRefreshGrants}
            disabled={isRefreshingGrants}
            aria-label="Refresh Grants from Grants.gov"
            title={refreshStatus?.message || 'Fetch newly posted Grants.gov opportunities'}
            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-200 transition-colors duration-150 hover:bg-slate-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60 disabled:cursor-wait whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshingGrants ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isRefreshingGrants ? 'Refreshing…' : 'Refresh Grants'}</span>
          </button>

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
