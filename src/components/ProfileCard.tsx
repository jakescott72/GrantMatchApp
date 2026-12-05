import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ENTITY_TYPES,
  NAICS_CATALOG,
  OWNER_STATUS_OPTIONS,
  US_STATES,
} from '../data/presets';
import type {
  BusinessProfile,
  EntityType,
  OwnerStatusId,
  ProfileFieldKey,
  SbaStandardsMap,
} from '../types/business';
import { formatCurrencyInput } from '../utils/businessParser';
import {
  fetchNaicsDictionary,
  searchNaicsLocal,
  type NaicsDictionaryItem,
} from '../utils/naicsDictionary';

interface ProfileCardProps {
  profile: BusinessProfile;
  inferredFields: ProfileFieldKey[];
  sbaStandards: SbaStandardsMap;
  hasAnalyzed: boolean;
  isConfirmed: boolean;
  hasUnsavedEdits: boolean;
  onUpdateField: <K extends keyof BusinessProfile>(
    field: K,
    value: BusinessProfile[K]
  ) => void;
  onToggleOwnerStatus: (status: OwnerStatusId) => void;
  onConfirmAndMatch: () => void;
  onEdit: () => void;
  onRevertEdits: () => void;
  onStartManualEntry: () => void;
}

function getLocalSbaPreview(profile: BusinessProfile, sbaStandards: SbaStandardsMap) {
  const std = profile.naicsCode ? sbaStandards[profile.naicsCode] : undefined;
  if (!std) return null;

  const headcount = profile.headcount
    ? parseInt(profile.headcount.replace(/[^0-9]/g, ''), 10)
    : null;
  const revenue = profile.annualRevenue
    ? parseInt(profile.annualRevenue.replace(/[^0-9]/g, ''), 10)
    : null;

  if (std.max_employees !== null) {
    const exceeds = headcount !== null && !Number.isNaN(headcount) && headcount > std.max_employees;
    return {
      exceeds,
      text: `SBA Standard (${profile.naicsCode}): ≤ ${std.max_employees.toLocaleString('en-US')} employees`,
    };
  }
  if (std.max_revenue_usd !== null) {
    const exceeds = revenue !== null && !Number.isNaN(revenue) && revenue > std.max_revenue_usd;
    return {
      exceeds,
      text: `SBA Standard (${profile.naicsCode}): ≤ $${std.max_revenue_usd.toLocaleString('en-US')} revenue`,
    };
  }
  return null;
}

export function ProfileCard({
  profile,
  inferredFields,
  sbaStandards,
  hasAnalyzed,
  isConfirmed,
  hasUnsavedEdits,
  onUpdateField,
  onToggleOwnerStatus,
  onConfirmAndMatch,
  onEdit,
  onRevertEdits,
  onStartManualEntry,
}: ProfileCardProps) {
  const [validationError, setValidationError] = useState<string | null>(null);

  const isInferred = (field: ProfileFieldKey) => inferredFields.includes(field);
  const sbaPreview = getLocalSbaPreview(profile, sbaStandards);

  const stateName =
    US_STATES.find((s) => s.code === profile.state)?.name ||
    profile.state ||
    'Not specified';

  const handleConfirmClick = () => {
    const missing: string[] = [];
    if (!profile.entityType) missing.push('Entity Type');
    if (!profile.state) missing.push('State');
    if (!profile.naicsCode.trim()) missing.push('NAICS Code');

    if (missing.length > 0) {
      setValidationError(
        `Please complete the required fields before matching: ${missing.join(', ')}.`
      );
      return;
    }

    setValidationError(null);
    onConfirmAndMatch();
  };

  const [naicsItems, setNaicsItems] = useState<NaicsDictionaryItem[]>([]);
  const [naicsQuery, setNaicsQuery] = useState('');
  const [isNaicsDropdownOpen, setIsNaicsDropdownOpen] = useState(false);

  useEffect(() => {
    fetchNaicsDictionary().then((items) => {
      setNaicsItems(items);
    });
  }, []);

  const filteredNaics = searchNaicsLocal(naicsItems, naicsQuery || profile.naicsCode || '', 80);

  const handleNaicsSelectEntry = (item: NaicsDictionaryItem) => {
    setValidationError(null);
    onUpdateField('naicsCode', item.code);
    onUpdateField('naicsTitle', item.title);
    setNaicsQuery('');
    setIsNaicsDropdownOpen(false);
  };

  if (!hasAnalyzed) {
    return (
      <section
        id="profile-section"
        aria-labelledby="profile-heading"
        className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-6 sm:p-8"
      >
        <div>
          <h2
            id="profile-heading"
            className="font-display text-xl font-semibold tracking-tight text-slate-900"
          >
            Structured Business Profile
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
            Click &ldquo;Analyze Business&rdquo; to populate your structured profile card
            for review, SBA size-standard verification, and grant matching.
          </p>

          <dl className="mt-6 divide-y divide-slate-100 border-t border-b border-slate-100 text-sm">
            {[
              ['Entity Type', 'Legal structure (LLC, C-Corp, Nonprofit, etc.)'],
              ['State / Jurisdiction', 'Primary operating state or territory'],
              ['Headcount & Annual Revenue', 'Checked against SBA NAICS size standards'],
              ['Inferred NAICS Code', '6-digit federal industry classification'],
              ['Owner Statuses', 'WOSB, MBE, VOSB, SDVOSB, 8(a), HUBZone, Rural'],
            ].map(([term, desc]) => (
              <div
                key={term}
                className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
              >
                <dt className="font-medium text-slate-800">{term}</dt>
                <dd className="text-xs text-slate-500 sm:text-right">{desc}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="mt-6 flex items-center justify-between gap-4">
          <span className="text-xs text-slate-500">
            Prefer to enter fields directly without text intake?
          </span>
          <button
            type="button"
            onClick={onStartManualEntry}
            className="inline-flex min-h-10 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Enter manually
          </button>
        </div>
      </section>
    );
  }

  if (isConfirmed) {
    return (
      <section
        id="profile-section"
        aria-labelledby="profile-heading"
        className="rounded-lg border border-slate-200 bg-white p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Profile Confirmed · Matched Against Cached Grants.gov Notices</span>
            </div>
            <h2
              id="profile-heading"
              className="mt-1.5 font-display text-xl font-semibold tracking-tight text-slate-900"
            >
              Confirmed Eligibility Record
            </h2>
          </div>

          <button
            type="button"
            onClick={onEdit}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Edit Profile</span>
          </button>
        </div>

        <dl className="divide-y divide-slate-100 text-sm">
          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">Entity Type</dt>
            <dd className="font-medium text-slate-900 sm:col-span-2">
              {profile.entityType || 'Not specified'}
            </dd>
          </div>

          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">Operating State</dt>
            <dd className="font-medium text-slate-900 sm:col-span-2">
              {stateName}
              {profile.state ? ` (${profile.state})` : ''}
            </dd>
          </div>

          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">Headcount</dt>
            <dd className="font-mono font-medium tabular-nums text-slate-900 sm:col-span-2">
              {profile.headcount ? `${profile.headcount} employees` : 'Not specified'}
            </dd>
          </div>

          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">Annual Revenue</dt>
            <dd className="font-mono font-medium tabular-nums text-slate-900 sm:col-span-2">
              {profile.annualRevenue || 'Not specified'}
            </dd>
          </div>

          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">NAICS Classification</dt>
            <dd className="text-slate-900 sm:col-span-2">
              <span className="font-mono font-medium tabular-nums">
                {profile.naicsCode || 'Not specified'}
              </span>
              {profile.naicsTitle && (
                <span className="text-slate-600"> — {profile.naicsTitle}</span>
              )}
            </dd>
          </div>

          <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
            <dt className="text-slate-500">Owner Statuses</dt>
            <dd className="font-medium text-slate-900 sm:col-span-2">
              {profile.ownerStatuses.length > 0
                ? profile.ownerStatuses.join(' · ')
                : 'None selected'}
            </dd>
          </div>
        </dl>

        {sbaPreview && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-md border px-3.5 py-2.5 text-xs ${
              sbaPreview.exceeds
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-slate-200 bg-slate-50 text-slate-700'
            }`}
          >
            {sbaPreview.exceeds ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            )}
            <span className="font-mono tabular-nums">{sbaPreview.text}</span>
            <span>· {sbaPreview.exceeds ? 'Exceeds SBA limit' : 'Within SBA small business limit'}</span>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-5">
          <button
            type="button"
            onClick={onConfirmAndMatch}
            className="inline-flex min-h-10 items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#142947] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Re-run Grant Match</span>
          </button>

        </div>
      </section>
    );
  }

  return (
    <section
      id="profile-section"
      aria-labelledby="profile-heading"
      className="rounded-lg border border-slate-200 bg-white p-6 sm:p-8"
    >
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2
            id="profile-heading"
            className="font-display text-xl font-semibold tracking-tight text-slate-900"
          >
            Review &amp; Confirm Profile
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
            Verify each extracted field below, then confirm to run hard filtering and AI
            evidence matching.
          </p>
        </div>
        <span className="font-mono text-xs tabular-nums text-slate-500">
          {inferredFields.length} extracted
        </span>
      </div>

      {validationError && (
        <div
          role="alert"
          className="mb-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {validationError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {/* Entity Type */}
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <label htmlFor="field-entity-type" className="text-sm font-medium text-slate-900">
              Entity Type
            </label>
            <span className="text-xs text-slate-500">
              {isInferred('entityType') ? 'Extracted' : 'Required'}
            </span>
          </div>
          <select
            id="field-entity-type"
            value={profile.entityType}
            onChange={(e) => {
              setValidationError(null);
              onUpdateField('entityType', e.target.value as EntityType);
            }}
            className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          >
            <option value="">Select entity type</option>
            {ENTITY_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        {/* Operating State */}
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <label htmlFor="field-state" className="text-sm font-medium text-slate-900">
              State
            </label>
            <span className="text-xs text-slate-500">
              {isInferred('state') ? 'Extracted' : 'Required'}
            </span>
          </div>
          <select
            id="field-state"
            value={profile.state}
            onChange={(e) => {
              setValidationError(null);
              onUpdateField('state', e.target.value);
            }}
            className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          >
            <option value="">Select state or territory</option>
            {US_STATES.map((st) => (
              <option key={st.code} value={st.code}>
                {st.name} ({st.code})
              </option>
            ))}
          </select>
        </div>

        {/* Headcount */}
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <label htmlFor="field-headcount" className="text-sm font-medium text-slate-900">
              Headcount
            </label>
            <span className="text-xs text-slate-500">
              {isInferred('headcount') ? 'Extracted' : 'Optional'}
            </span>
          </div>
          <input
            id="field-headcount"
            type="number"
            min={0}
            max={100000}
            inputMode="numeric"
            value={profile.headcount}
            onChange={(e) => onUpdateField('headcount', e.target.value)}
            placeholder="e.g. 14"
            className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
        </div>

        {/* Annual Revenue */}
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <label htmlFor="field-revenue" className="text-sm font-medium text-slate-900">
              Annual Revenue (USD)
            </label>
            <span className="text-xs text-slate-500">
              {isInferred('annualRevenue') ? 'Extracted' : 'Optional'}
            </span>
          </div>
          <input
            id="field-revenue"
            type="text"
            inputMode="numeric"
            value={profile.annualRevenue}
            onChange={(e) => onUpdateField('annualRevenue', e.target.value)}
            onBlur={(e) => {
              const formatted = formatCurrencyInput(e.target.value);
              if (formatted) {
                onUpdateField('annualRevenue', formatted);
              }
            }}
            placeholder="e.g. $1,400,000"
            className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
        </div>
      </div>

      {/* Inferred NAICS Code */}
      <div className="mt-5 border-t border-slate-100 pt-5">
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <label htmlFor="field-naics-code" className="text-sm font-medium text-slate-900">
            Inferred NAICS Code
          </label>
          <span className="text-xs text-slate-500">
            {isInferred('naicsCode') ? 'Inferred from text' : 'Required'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 relative">
          <input
            id="field-naics-code"
            type="text"
            maxLength={6}
            inputMode="numeric"
            value={profile.naicsCode}
            onChange={(e) => {
              setValidationError(null);
              const cleaned = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
              onUpdateField('naicsCode', cleaned);
              const found = naicsItems.find((n) => n.code === cleaned);
              if (found) {
                onUpdateField('naicsTitle', found.title);
              }
            }}
            placeholder="6-digit code"
            className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 placeholder:font-sans placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 sm:col-span-4"
          />
          <div className="relative sm:col-span-8">
            <input
              type="text"
              value={isNaicsDropdownOpen ? naicsQuery : (profile.naicsTitle ? `${profile.naicsCode} — ${profile.naicsTitle}` : naicsQuery)}
              onFocus={() => setIsNaicsDropdownOpen(true)}
              onChange={(e) => {
                setNaicsQuery(e.target.value);
                setIsNaicsDropdownOpen(true);
              }}
              placeholder="Search 2022 NAICS industries, keywords, or codes..."
              className="block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />
            {isNaicsDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-10"
                  onClick={() => setIsNaicsDropdownOpen(false)}
                />
                <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
                  {filteredNaics.length === 0 ? (
                    <div className="px-4 py-3 text-xs text-slate-500">
                      No matching 2022 NAICS industries found.
                    </div>
                  ) : (
                    filteredNaics.map((item) => (
                      <button
                        key={item.code}
                        type="button"
                        onClick={() => handleNaicsSelectEntry(item)}
                        className={`flex w-full flex-col px-3.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 cursor-pointer ${
                          profile.naicsCode === item.code ? 'bg-slate-50 font-semibold' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-slate-900">{item.code}</span>
                          <span className="text-[10px] text-slate-400 uppercase">{item.level}</span>
                        </div>
                        <span className="text-slate-700">{item.title}</span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {sbaPreview && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
              sbaPreview.exceeds
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-slate-200 bg-slate-50 text-slate-700'
            }`}
          >
            {sbaPreview.exceeds ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
            )}
            <span className="font-mono tabular-nums">{sbaPreview.text}</span>
            <span>· {sbaPreview.exceeds ? 'Exceeds SBA size standard' : 'Qualifies as SBA small business'}</span>
          </div>
        )}
      </div>

      {/* Owner Statuses */}
      <div className="mt-5 border-t border-slate-100 pt-5">
        <div className="mb-2.5 flex items-baseline justify-between gap-2">
          <span id="owner-status-label" className="text-sm font-medium text-slate-900">
            Owner Statuses &amp; SBA Designations
          </span>
          <span className="text-xs text-slate-500">
            {profile.ownerStatuses.length > 0
              ? `${profile.ownerStatuses.length} selected`
              : 'Select all that apply'}
          </span>
        </div>

        <div
          role="group"
          aria-labelledby="owner-status-label"
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {OWNER_STATUS_OPTIONS.map((option) => {
            const selected = profile.ownerStatuses.includes(option.id);
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onToggleOwnerStatus(option.id)}
                className={`flex min-h-11 items-center justify-between gap-3 rounded-md border px-3.5 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer ${
                  selected
                    ? 'border-slate-900 bg-slate-900/5 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className="min-w-0 truncate text-xs">
                  <span className="font-mono font-medium text-slate-900">
                    {option.code}
                  </span>
                  <span className="text-slate-500"> · {option.label}</span>
                </span>
                <span
                  aria-hidden="true"
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    selected
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  {selected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Actions */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-5">
        <button
          type="button"
          onClick={handleConfirmClick}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#142947] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
        >
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Confirm &amp; Match Grants</span>
        </button>

        {hasUnsavedEdits && (
          <button
            type="button"
            onClick={() => {
              setValidationError(null);
              onRevertEdits();
            }}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Revert to extracted</span>
          </button>
        )}
      </div>
    </section>
  );
}
