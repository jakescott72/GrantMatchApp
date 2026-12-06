import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import type {
  EligibilityTier,
  GrantMatchResult,
  MatchGrantsApiResponse,
} from '../types/business';

interface ShortlistSectionProps {
  result: MatchGrantsApiResponse | null;
  matchError: string | null;
  onRetry: () => void;
  onOpenScorecard: () => void;
}

type TierFilter = 'ALL' | EligibilityTier;

function formatAwardCeiling(ceiling: number | null): string {
  if (ceiling === null || ceiling === undefined) return 'Not specified';
  if (ceiling === 0) return '$0 / Non-funding';
  return `$${ceiling.toLocaleString('en-US')}`;
}

function formatCloseDate(closeDate: string | null): string {
  if (!closeDate) return 'Rolling / Open';
  const parsed = Date.parse(closeDate);
  if (Number.isNaN(parsed)) return closeDate;
  return new Date(parsed).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getDaysRemaining(closeDate: string | null): { text: string; urgent: boolean } {
  if (!closeDate) return { text: 'Rolling', urgent: false };
  const parsed = Date.parse(closeDate);
  if (Number.isNaN(parsed)) return { text: closeDate, urgent: false };
  const diffDays = Math.ceil((parsed - Date.now()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return { text: 'Closed', urgent: false };
  if (diffDays === 0) return { text: 'Today', urgent: true };
  if (diffDays < 30) return { text: `${diffDays}d left`, urgent: true };
  return { text: `${diffDays}d left`, urgent: false };
}

function getFitTriggerLabel(match: GrantMatchResult): string {
  const reason = match.applicantFitReason || '';
  const matchGroup = reason.match(/Title matched:\s*"([^"]+)"/i);
  if (matchGroup && matchGroup[1]) {
    return `Keyword: "${matchGroup[1]}"`;
  }
  if (match.applicantFit === 'Strong Fit') return 'Exact Title Match';
  if (match.applicantFit === 'Moderate Fit') return 'Title Keyword Match';
  return 'No Title Match';
}

function TierBadge({ tier }: { tier: EligibilityTier }) {
  if (tier === 'Likely Eligible') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 whitespace-nowrap shrink-0 shadow-2xs">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
        <span>Likely Eligible</span>
      </span>
    );
  }
  if (tier === 'Possibly Eligible') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-950 whitespace-nowrap shrink-0 shadow-2xs">
        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
        <span>Possibly Eligible</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-900 whitespace-nowrap shrink-0 shadow-2xs">
      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-700" aria-hidden="true" />
      <span>Not Eligible</span>
    </span>
  );
}

function ApplicantFitBadge({ level, reason }: { level: 'Strong Fit' | 'Moderate Fit' | 'Low Fit'; reason: string }) {
  const [showReason, setShowReason] = useState(false);
  const colorClass =
    level === 'Strong Fit'
      ? 'bg-emerald-100 text-emerald-900 border-emerald-400 font-bold shadow-2xs'
      : level === 'Moderate Fit'
      ? 'bg-amber-100 text-amber-950 border-amber-400 font-bold shadow-2xs'
      : 'bg-slate-200 text-slate-800 border-slate-400 font-semibold shadow-2xs';

  return (
    <div className="relative inline-block">
      <button
        type="button"
        title={reason || 'Click or hover to view fit logic'}
        onClick={() => setShowReason(!showReason)}
        onMouseEnter={() => setShowReason(true)}
        onMouseLeave={() => setShowReason(false)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${colorClass} cursor-help transition-all`}
      >
        <Sparkles className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
        <span>{level}</span>
      </button>
      {showReason && reason && (
        <div className="absolute right-0 top-full z-20 mt-1.5 w-64 rounded-md border border-slate-200 bg-white p-2.5 text-xs text-slate-700 shadow-xl">
          <span className="font-semibold block text-slate-900 mb-0.5">Fit Logic:</span>
          <span>{reason}</span>
        </div>
      )}
    </div>
  );
}

function ShortlistCard({ match }: { match: GrantMatchResult }) {
  const isDisqualified = match.eligibilityTier === 'Not Eligible';
  const daysInfo = getDaysRemaining(match.closeDate);

  return (
    <article className={`rounded-xl border bg-white p-6 shadow-xs transition-shadow hover:shadow-md ${isDisqualified ? 'border-red-200 bg-red-50/20' : 'border-slate-200'}`}>
      
      {/* 1. Unified Card Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0 flex-1">
          {/* Metadata Row */}
          <div className="font-mono text-xs text-slate-500 tracking-wide uppercase flex items-center gap-2">
            <span>{match.agency}</span>
            <span>{match.opportunityNumber}</span>
          </div>

          {/* Title */}
          <h3 className="mt-1.5 font-display text-base font-semibold leading-snug text-slate-900 sm:text-lg">
            {match.title}
          </h3>
        </div>

        {/* Top-Right Status Cluster */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <ApplicantFitBadge level={match.applicantFit || 'Moderate Fit'} reason={match.applicantFitReason || ''} />
          </div>
          <TierBadge tier={match.eligibilityTier} />
        </div>
      </div>

      {/* 2. Compact KPI Metric Strip */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* Award Ceiling */}
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3">
          <span className="block text-[11px] font-medium uppercase tracking-wider text-slate-500">Award Ceiling</span>
          <span className="mt-1 block font-numeric text-sm font-semibold tracking-tight text-slate-900 tabular-nums">
            {formatAwardCeiling(match.awardCeiling)}
          </span>
        </div>

        {/* Close Date */}
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3">
          <span className="block text-[11px] font-medium uppercase tracking-wider text-slate-500">Application Deadline</span>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-numeric text-sm font-semibold tracking-tight text-slate-900 tabular-nums">
              {formatCloseDate(match.closeDate)}
            </span>
            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${daysInfo.urgent ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'}`}>
              {daysInfo.text}
            </span>
          </div>
        </div>
      </div>

      {/* Conditional Eligibility Check Callout for Possibly Eligible */}
      {match.eligibilityTier === 'Possibly Eligible' && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-950">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <span className="font-semibold block mb-0.5">Eligibility Verification Required:</span>
              <span>{match.entityWarningReason || 'Check that your legal entity structure qualifies.'}</span>
            </div>
          </div>
        </div>
      )}

      {isDisqualified && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
          <span className="font-semibold block mb-0.5">Disqualifying rule:</span>
          <span>{match.disqualifyingRule}</span>
        </div>
      )}

      {match.quotedEvidence.length > 0 && (
        <div className="mt-3 text-xs text-slate-700">
          <span className="font-semibold block mb-1 text-slate-900">From the notice:</span>
          {match.quotedEvidence.map((e) => (
            <blockquote key={e.passageId} className="mt-1 border-l-2 border-slate-300 pl-3">
              &ldquo;{e.quote}&rdquo;
            </blockquote>
          ))}
        </div>
      )}

      {/* Footer Action: Grants.gov Link */}
      <div className="mt-5 flex items-center justify-end border-t border-slate-100 pt-4">
        <a
          href={match.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shadow-2xs cursor-pointer"
        >
          <span>View on Grants.gov</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </a>
      </div>
    </article>
  );
}

export function ShortlistSection({
  result,
  matchError,
  onRetry,
  onOpenScorecard,
}: ShortlistSectionProps) {
  const [tierFilter, setTierFilter] = useState<TierFilter>('ALL');

  if (!result && !matchError) {
    return null;
  }

  const matches = result?.matches ?? [];
  const counts = {
    ALL: matches.length,
    'Likely Eligible': matches.filter((m) => m.eligibilityTier === 'Likely Eligible')
      .length,
    'Possibly Eligible': matches.filter((m) => m.eligibilityTier === 'Possibly Eligible')
      .length,
    'Not Eligible': matches.filter((m) => m.eligibilityTier === 'Not Eligible').length,
  };

  const visibleMatches =
    tierFilter === 'ALL'
      ? matches
      : matches.filter((m) => m.eligibilityTier === tierFilter);

  return (
    <section
      id="shortlist-section"
      aria-labelledby="shortlist-heading"
      className="mt-12 border-t border-slate-200 pt-10"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="shortlist-heading"
            className="font-display text-xl font-semibold tracking-tight text-slate-900"
          >
            Shortlist of Federal Grant Opportunities
          </h2>
        </div>
      </div>

      {/* Error State */}
      {matchError && (
        <div
          role="alert"
          className="mt-6 flex flex-col items-start justify-between gap-4 rounded-lg border border-red-200 bg-red-50 p-6 sm:flex-row sm:items-center"
        >
          <div>
            <h3 className="font-display text-sm font-semibold text-red-900">
              Unable to generate grant shortlist
            </h3>
            <p className="mt-1 text-sm text-red-800">{matchError}</p>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-10 items-center justify-center rounded-md bg-red-800 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-red-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Retry Matching
          </button>
        </div>
      )}

      {/* Populated Results */}
      {result && (
        <>
          {/* Interactive Tier Filter Segmented Control */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <div
              role="tablist"
              aria-label="Filter shortlist by eligibility tier"
              className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
            >
              {(
                ['ALL', 'Likely Eligible', 'Possibly Eligible', 'Not Eligible'] as const
              ).map((tier) => {
                const active = tierFilter === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTierFilter(tier as TierFilter)}
                    className={`min-h-9 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tier === 'ALL' ? 'All Notices' : tier}{' '}
                    <span className="font-mono tabular-nums text-slate-500">
                      ({counts[tier]})
                    </span>
                  </button>
                );
              })}
            </div>

            <span className="text-xs text-slate-500 tabular-nums">
              Showing {visibleMatches.length} of {matches.length} notices
            </span>
          </div>

          {/* Shortlist Cards */}
          {visibleMatches.length === 0 ? (
            <div className="mt-5 rounded-lg border border-slate-200 bg-white p-8 text-center">
              <p className="text-sm text-slate-600">
                No notices in the current shortlist match the &ldquo;{tierFilter}&rdquo;
                filter.
              </p>
              <button
                type="button"
                onClick={() => setTierFilter('ALL')}
                className="mt-3 text-sm font-medium text-slate-900 underline underline-offset-4 cursor-pointer"
              >
                Show all ranked notices
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              {visibleMatches.map((match) => (
                <ShortlistCard key={match.grantId} match={match} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
