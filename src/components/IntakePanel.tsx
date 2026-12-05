import { ArrowRight, Loader2, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { RefObject } from 'react';
import { BUSINESS_PRESETS } from '../data/presets';
import type { BusinessPreset, PiiRedactionResult } from '../types/business';
import { formatRedactionNotice, scrubPii } from '../utils/piiScrubber';

interface IntakePanelProps {
  description: string;
  activePresetId: string | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  isAnalyzing: boolean;
  analyzeError: string | null;
  lastRedaction: PiiRedactionResult | null;
  variant?: 'hero' | 'compact';
  onDescriptionChange: (value: string) => void;
  onSelectPreset: (preset: BusinessPreset) => void;
  onAnalyze: () => void;
  onClear: () => void;
  onStartManualEntry?: () => void;
}

export function IntakePanel({
  description,
  activePresetId,
  textareaRef,
  isAnalyzing,
  analyzeError,
  lastRedaction,
  variant = 'compact',
  onDescriptionChange,
  onSelectPreset,
  onAnalyze,
  onClear,
  onStartManualEntry,
}: IntakePanelProps) {
  const trimmedLength = description.trim().length;
  const canAnalyze = trimmedLength > 0 && !isAnalyzing;
  const livePiiPreview = trimmedLength > 0 ? scrubPii(description) : null;

  if (variant === 'hero') {
    return (
      <section
        id="intake-section"
        aria-labelledby="intake-hero-heading"
        className="mx-auto w-full max-w-2xl"
      >
        <h1
          id="intake-hero-heading"
          className="font-display text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl text-balance"
        >
          Tell us about your small business.
        </h1>

        <div className="mt-6">
          <label htmlFor="business-description" className="sr-only">
            Business description
          </label>
          <textarea
            ref={textareaRef}
            id="business-description"
            rows={6}
            maxLength={4000}
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            placeholder="Describe what you do, your entity type (LLC, C-Corp, Nonprofit), state, team size, annual revenue, and any owner designations (WOSB, MBE, Veteran)..."
            className="block w-full resize-y rounded-xl border border-slate-200 bg-white px-5 py-4 text-base leading-relaxed text-slate-900 caret-slate-900 placeholder:text-slate-400 shadow-2xs transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/12"
          />

          {livePiiPreview && livePiiPreview.totalRedacted > 0 && (
            <div
              role="status"
              className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>
                <span className="font-semibold">Sensitive info detected:</span>{' '}
                {formatRedactionNotice(livePiiPreview.counts).replace(
                  'Automatically stripped',
                  'Will automatically strip'
                )}
              </span>
            </div>
          )}

          {analyzeError && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
            >
              {analyzeError}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onAnalyze}
                disabled={!canAnalyze}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#142947] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                    <span>Analyzing Business...</span>
                  </>
                ) : (
                  <>
                    <span>Analyze Business</span>
                    <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </>
                )}
              </button>

              {description.length > 0 && (
                <button
                  type="button"
                  onClick={onClear}
                  disabled={isAnalyzing}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            {onStartManualEntry && (
              <button
                type="button"
                onClick={onStartManualEntry}
                disabled={isAnalyzing}
                className="text-xs font-medium text-slate-500 underline-offset-4 transition-colors hover:text-slate-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
              >
                Enter profile manually
              </button>
            )}
          </div>
        </div>

        {/* Minimalist synthetic example presets */}
        <div className="mt-10 border-t border-slate-100 pt-6">
          <p className="text-xs font-medium text-slate-400">
            Or try a sample business
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {BUSINESS_PRESETS.map((preset) => {
              const isSelected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  aria-pressed={isSelected}
                  className={`flex min-h-11 flex-col items-start justify-center rounded-lg border px-3.5 py-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer ${
                    isSelected
                      ? 'border-slate-900 bg-slate-50 text-slate-900'
                      : 'border-slate-200/80 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50/70'
                  }`}
                >
                  <span className="w-full truncate text-xs font-medium text-slate-900">
                    {preset.label}
                  </span>
                  <span className="mt-0.5 w-full truncate text-xs text-slate-500">
                    {preset.summary}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      id="intake-section"
      aria-labelledby="intake-heading"
      className="rounded-lg border border-slate-200 bg-white p-6 sm:p-8"
    >
      <div className="mb-5">
        <h2
          id="intake-heading"
          className="font-display text-xl font-semibold tracking-tight text-slate-900"
        >
          Business Description
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          Update your plain-English description or switch presets to re-extract your
          profile.
        </p>
      </div>

      <div className="mb-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {BUSINESS_PRESETS.map((preset) => {
            const isSelected = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset)}
                aria-pressed={isSelected}
                className={`flex min-h-10 flex-col items-start justify-center rounded-md border px-3 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer ${
                  isSelected
                    ? 'border-slate-900 bg-slate-50 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="w-full truncate text-xs font-semibold text-slate-900">
                  {preset.label}
                </span>
                <span className="mt-0.5 w-full truncate text-xs text-slate-500">
                  {preset.summary}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-slate-100 pt-4">
        <div className="mb-2 flex items-center justify-between gap-4">
          <label
            htmlFor="business-description"
            className="text-sm font-medium text-slate-900"
          >
            Description
          </label>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {description.length} chars
          </span>
        </div>

        <textarea
          ref={textareaRef}
          id="business-description"
          rows={6}
          maxLength={4000}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          placeholder="Describe your small business..."
          className="block w-full resize-y rounded-md border border-slate-300 bg-white px-4 py-3 text-sm leading-relaxed text-slate-900 caret-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
        />

        {livePiiPreview && livePiiPreview.totalRedacted > 0 && (
          <div
            role="status"
            className="mt-3 flex items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <span className="font-semibold">Sensitive info detected:</span>{' '}
              {formatRedactionNotice(livePiiPreview.counts).replace(
                'Automatically stripped',
                'Will automatically strip'
              )}
            </div>
          </div>
        )}

        {lastRedaction &&
          lastRedaction.totalRedacted > 0 &&
          (!livePiiPreview || livePiiPreview.totalRedacted === 0) && (
            <div
              role="status"
              className="mt-3 flex items-start gap-2.5 rounded-md border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900"
            >
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>{formatRedactionNotice(lastRedaction.counts)}</span>
            </div>
          )}

        {analyzeError && (
          <div
            role="alert"
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
          >
            {analyzeError}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onAnalyze}
            disabled={!canAnalyze}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#142947] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                <span>Analyzing Business...</span>
              </>
            ) : (
              <>
                <span>Re-analyze Business</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </>
            )}
          </button>

          {description.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              disabled={isAnalyzing}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Clear text</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
