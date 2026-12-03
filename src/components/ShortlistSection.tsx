import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
} from 'lucide-react';
import { useState } from 'react';
import type {
  EligibilityTier,
  GrantMatchResult,
  MatchGrantsApiResponse,
} from '../types/business';

interface ShortlistSectionProps {
  result: MatchGrantsApiResponse | null;
  isMatching: boolean;
  matchError: string | null;
  onRetry: () => void;
  onOpenScorecard: () => void;
}

type TierFilter = 'ALL' | 'Likely Eligible' | 'Possibly Eligible';

function formatAwardCeiling(ceiling: number | null): string {
  if (ceiling === null || ceiling === undefined) return 'Not specified';
  if (ceiling === 0) return '$0 / Non-funding notice';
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

function TierBadge({ tier }: { tier: EligibilityTier }) {
  if (tier === 'Likely Eligible') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
        <span>Likely Eligible</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 whitespace-nowrap shrink-0">
      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
      <span>Possibly Eligible</span>
    </span>
  );
}

function ShortlistCard({ match }: { match: GrantMatchResult }) {
  const topQuestion =
    match.missingInfoQuestions[0] ||
    'Confirm specific agency submission guidelines before applying.';

  return (
    <article className="rounded-lg border border-slate-200 bg-white p-6 transition-shadow hover:shadow-xs">
      {/* Header Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span className="font-medium text-slate-700">{match.agency}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{match.opportunityNumber}</span>
          </div>

          <h3 className="mt-1.5 font-display text-base font-semibold leading-snug text-slate-900 sm:text-lg">
            {match.title}
          </h3>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <TierBadge tier={match.eligibilityTier} />
        </div>
      </div>

      {/* Exactly 3 Easy-to-Read Bullets with Icons */}
      <ul className="mt-5 space-y-3.5 text-xs sm:text-sm text-slate-700">
        {/* Bullet 1: Fit / Summary */}
        <li className="flex items-start gap-3">
          <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <div>
            <span className="font-semibold text-slate-900">Summary: </span>
            <span>{match.summaryReason}</span>
          </div>
        </li>

        {/* Bullet 2: Award & Deadline */}
        <li className="flex items-start gap-3">
          <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <div>
            <span className="font-semibold text-slate-900">Award &amp; Deadline: </span>
            <span className="font-mono tabular-nums font-semibold text-emerald-600">
              {formatAwardCeiling(match.awardCeiling)}
            </span>
            <span className="text-slate-500"> (Close: </span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {formatCloseDate(match.closeDate)}
            </span>
            <span className="text-slate-500">)</span>
          </div>
        </li>

        {/* Bullet 3: Key Question */}
        <li className="flex items-start gap-3">
          <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-700">
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
          <div>
            <span className="font-semibold text-slate-900">Key Question: </span>
            <span>{topQuestion}</span>
          </div>
        </li>
      </ul>

      {match.disqualifyingRule && (
        <div role="note" className="mt-4 rounded-md border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
          <span className="font-semibold">Caveat: </span>
          <span>{match.disqualifyingRule}</span>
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
  isMatching,
  matchError,
  onRetry,
  onOpenScorecard,
}: ShortlistSectionProps) {
  const [tierFilter, setTierFilter] = useState<TierFilter>('ALL');

  if (!isMatching && !result && !matchError) {
    return null;
  }

  const matches = result?.matches ?? [];
  const counts = {
    ALL: matches.length,
    'Likely Eligible': matches.filter((m) => m.eligibilityTier === 'Likely Eligible')
      .length,
    'Possibly Eligible': matches.filter((m) => m.eligibilityTier === 'Possibly Eligible')
      .length,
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
            Ranked Federal Grant Shortlist
          </h2>
        </div>

        <button
          type="button"
          onClick={onOpenScorecard}
          className="inline-flex min-h-9 items-center self-start text-xs font-medium text-slate-900 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:self-auto cursor-pointer"
        >
          View QA Extraction Scorecard &amp; Cache
        </button>
      </div>

      {/* Loading Skeleton */}
      {isMatching && (
        <div className="mt-6 space-y-4" aria-live="polite" aria-busy="true">
          <div className="rounded-lg border border-slate-200 bg-white p-5">
            <p className="text-sm font-medium text-slate-700">
              Finding you grant opportunities...
            </p>
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-12 animate-pulse rounded bg-slate-100" />
              ))}
            </div>
          </div>
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-52 animate-pulse rounded-lg border border-slate-200 bg-white p-6"
            />
          ))}
        </div>
      )}

      {/* Error State */}
      {!isMatching && matchError && (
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
      {!isMatching && result && (
        <>
          {/* Interactive Tier Filter Segmented Control */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <div
              role="tablist"
              aria-label="Filter shortlist by eligibility tier"
              className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
            >
              {(
                ['ALL', 'Likely Eligible', 'Possibly Eligible'] as const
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
                    {tier === 'ALL' ? 'All Matches' : tier}{' '}
                    <span className="font-mono tabular-nums text-slate-500">
                      ({counts[tier]})
                    </span>
                  </button>
                );
              })}
            </div>

            <span className="text-xs text-slate-500 tabular-nums">
              Showing {visibleMatches.length} of {matches.length} ranked notices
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
