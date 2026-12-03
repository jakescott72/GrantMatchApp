import { ShieldCheck } from 'lucide-react';

interface PrivacyFooterProps {
  hasSessionData: boolean;
  onClearSession: () => void;
  onOpenScorecard: () => void;
}

export function PrivacyFooter({
  hasSessionData,
  onClearSession,
  onOpenScorecard,
}: PrivacyFooterProps) {
  return (
    <footer
      id="privacy-notice"
      aria-label="Privacy notice"
      className="mt-auto border-t border-slate-200 bg-white"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-6 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="flex items-start gap-3 sm:items-center">
          <ShieldCheck
            className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 sm:mt-0"
            aria-hidden="true"
          />
          <p className="text-xs leading-relaxed text-slate-600">
            <span className="font-semibold text-slate-800">Ephemeral session memory:</span>{' '}
            No user accounts or persistent databases are used, and emails, phone numbers,
            SSNs, and EINs are stripped via regex prior to AI analysis. Closing or
            refreshing this page clears all session inputs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenScorecard}
            className="text-xs font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
          >
            QA Scorecard (94.2%)
          </button>

          {hasSessionData && (
            <button
              type="button"
              onClick={onClearSession}
              className="inline-flex min-h-9 items-center justify-center rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
            >
              Clear session memory
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
