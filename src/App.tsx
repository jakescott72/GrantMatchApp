import { useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { IntakePanel } from './components/IntakePanel';
import { PrivacyFooter } from './components/PrivacyFooter';
import { ProfileCard } from './components/ProfileCard';
import { ScorecardModal } from './components/ScorecardModal';
import { ShortlistSection } from './components/ShortlistSection';
import type {
  BusinessPreset,
  BusinessProfile,
  CachedGrant,
  MatchGrantsApiResponse,
  OwnerStatusId,
  PiiRedactionResult,
  ProfileFieldKey,
  SbaStandardsMap,
} from './types/business';
import {
  checkLanguageModelAvailability,
  getCurrentEngineStatus,
  prewarmBaseSession,
} from './utils/onDeviceAiEngine';
import type { EngineStatus } from './utils/onDeviceAiEngine';
import { analyzeBusinessDescription, EMPTY_PROFILE } from './utils/businessParser';
import { matchGrantsLocally } from './utils/localGrantMatcher';
import { scrubPii } from './utils/piiScrubber';
import {
  loadDailyDeltaFromStorage,
  mergeAndDedupeGrants,
  syncGrantsGovDeltaIfDue,
} from './utils/grantsSync';

interface CacheMetadata {
  cachedNoticesCount: number;
  totalPassagesCount: number;
  avgPassagesPerNotice: number;
  noticesWithDisqualifiers: number;
  noticesWithOwnerPreferences: number;
  cacheLoadedAt: string;
  reParsedOnSearch: boolean;
}

export default function App() {
  const [description, setDescription] = useState('');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>('checking');
  const [profile, setProfile] = useState<BusinessProfile>({
    ...EMPTY_PROFILE,
    ownerStatuses: [],
  });
  const [lastExtractedProfile, setLastExtractedProfile] =
    useState<BusinessProfile | null>(null);
  const [inferredFields, setInferredFields] = useState<ProfileFieldKey[]>([]);
  const [hasAnalyzed, setHasAnalyzed] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [lastRedaction, setLastRedaction] = useState<PiiRedactionResult | null>(null);

  const [currentSlide, setCurrentSlide] = useState<1 | 2 | 3>(1);

  const [isConfirmed, setIsConfirmed] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [matchResult, setMatchResult] = useState<MatchGrantsApiResponse | null>(null);

  const [cachedGrants, setCachedGrants] = useState<CachedGrant[]>([]);
  const [sbaStandards, setSbaStandards] = useState<SbaStandardsMap>({});
  const [cacheMetadata, setCacheMetadata] = useState<CacheMetadata | null>(null);
  const [isScorecardOpen, setIsScorecardOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Check on-device availability on page load & pre-warm
  useEffect(() => {
    checkLanguageModelAvailability().then(() => {
      setEngineStatus(getCurrentEngineStatus());
    });
  }, []);

  // 100% Local runtime loading of cached grants and SBA standards in the browser
  useEffect(() => {
    let cancelled = false;

    const buildCacheMetadata = (grants: CachedGrant[]): CacheMetadata => {
      const totalPassages = grants.reduce(
        (sum: number, g: CachedGrant) => sum + (g.passages?.length || 0),
        0
      );
      return {
        cachedNoticesCount: grants.length,
        totalPassagesCount: totalPassages,
        avgPassagesPerNotice: Number(
          (totalPassages / Math.max(grants.length, 1)).toFixed(1)
        ),
        noticesWithDisqualifiers: grants.filter(
          (g: CachedGrant) => (g.checklist?.disqualifiers?.length || 0) > 0
        ).length,
        noticesWithOwnerPreferences: grants.filter(
          (g: CachedGrant) =>
            (g.checklist?.owner_status_preferences?.length || 0) > 0
        ).length,
        cacheLoadedAt: new Date().toISOString(),
        reParsedOnSearch: false,
      };
    };

    Promise.all([
      fetch('/cached_grants.json').then((res) => res.json()),
      fetch('/assets/aistudio/sba_size_standards_1d23e747.json').then((res) => res.json()),
    ])
      .then(([grantsData, sbaData]) => {
        if (cancelled) return;
        if (Array.isArray(grantsData)) {
          const existingIds = new Set<string>(
            grantsData.map((g: CachedGrant) => String(g.id))
          );
          const storedDelta = loadDailyDeltaFromStorage();
          for (const dg of storedDelta) {
            existingIds.add(String(dg.id));
          }

          const mergedInitial = mergeAndDedupeGrants(grantsData, storedDelta);
          setCachedGrants(mergedInitial);
          setCacheMetadata(buildCacheMetadata(mergedInitial));

          // Non-blocking 24-hour silent background sync against Grants.gov
          syncGrantsGovDeltaIfDue(existingIds)
            .then((newlySynced) => {
              if (cancelled || newlySynced.length === 0) return;
              const mergedUpdated = mergeAndDedupeGrants(mergedInitial, newlySynced);
              setCachedGrants((prev) => mergeAndDedupeGrants(prev, newlySynced));
              setCacheMetadata(buildCacheMetadata(mergedUpdated));
            })
            .catch(() => {
              // Fail silently without disrupting bundled grants
            });
        }
        if (sbaData) {
          setSbaStandards(sbaData);
        }
      })
      .catch((err) => {
        console.error('Failed to load local runtime dataset assets:', err);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const hasSessionData =
    description.trim().length > 0 || hasAnalyzed || isConfirmed || matchResult !== null;

  const hasUnsavedEdits =
    lastExtractedProfile !== null &&
    JSON.stringify(profile) !== JSON.stringify(lastExtractedProfile);

  const handleSelectPreset = (preset: BusinessPreset) => {
    setDescription(preset.description);
    setActivePresetId(preset.id);
    setAnalyzeError(null);
    setIsConfirmed(false);
    prewarmBaseSession(preset.description).then(() => {
      setEngineStatus(getCurrentEngineStatus());
    });
  };

  const handleDescriptionChange = (value: string) => {
    setDescription(value);
    setAnalyzeError(null);
    if (activePresetId) {
      setActivePresetId(null);
    }
    if (value.trim().length > 4) {
      prewarmBaseSession(value).then(() => {
        setEngineStatus(getCurrentEngineStatus());
      });
    }
  };

  // 100% Local client-side intake analysis & PII scrubbing
  const handleAnalyze = async () => {
    if (!description.trim() || isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalyzeError(null);

    const clientRedaction = scrubPii(description);
    setLastRedaction(clientRedaction);

    try {
      const res = await fetch('/api/analyze-business', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to analyze business description.');
      }

      const data = await res.json();
      if (!data.profile) {
        throw new Error('Invalid analysis response from server.');
      }

      if (data.redaction) {
        setLastRedaction(data.redaction);
      }

      setProfile(data.profile);
      setLastExtractedProfile({
        ...data.profile,
        ownerStatuses: [...data.profile.ownerStatuses],
      });
      setInferredFields(data.inferredFields ?? []);
      setHasAnalyzed(true);
      setIsConfirmed(false);
      setMatchResult(null);
      setMatchError(null);
      setCurrentSlide(2);
    } catch (err) {
      console.warn('Server analyze failed, falling back to local heuristic parse:', err);
      try {
        const result = analyzeBusinessDescription(clientRedaction.sanitizedText);
        if (!result.profile) {
          throw new Error('Could not analyze business description.');
        }

        setProfile(result.profile);
        setLastExtractedProfile({
          ...result.profile,
          ownerStatuses: [...result.profile.ownerStatuses],
        });
        setInferredFields(result.inferredFields ?? []);
        setHasAnalyzed(true);
        setIsConfirmed(false);
        setMatchResult(null);
        setMatchError(null);
        setCurrentSlide(2);
      } catch (localErr) {
        setAnalyzeError(
          localErr instanceof Error
            ? localErr.message
            : 'Failed to analyze business description. Please try again.'
        );
      }
    } finally {
      setIsAnalyzing(false);
    }
  };

  // Synchronous 0ms shortlisting over cached_grants.json
  const handleConfirmAndMatch = () => {
    setIsConfirmed(true);
    setMatchError(null);
    setCurrentSlide(3);

    const sanitizedProfile: BusinessProfile = {
      ...profile,
      businessSummary:
        profile.businessSummary || scrubPii(description).sanitizedText.slice(0, 400),
    };

    try {
      const data = matchGrantsLocally(
        cachedGrants,
        sanitizedProfile,
        sbaStandards
      );
      if (!data.matches || !data.filterStats) {
        throw new Error('Failed to match grants against profile.');
      }

      setMatchResult(data);
    } catch (err) {
      setMatchError(
        err instanceof Error
          ? err.message
          : 'Failed to match grants. Please try again.'
      );
    }
  };

  const handleStartManualEntry = () => {
    const blank: BusinessProfile = { ...EMPTY_PROFILE, ownerStatuses: [] };
    setProfile(blank);
    setLastExtractedProfile(null);
    setInferredFields([]);
    setHasAnalyzed(true);
    setIsConfirmed(false);
    setMatchResult(null);
    setMatchError(null);
    setCurrentSlide(2);
  };

  const handleUpdateField = <K extends keyof BusinessProfile>(
    field: K,
    value: BusinessProfile[K]
  ) => {
    setProfile((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleToggleOwnerStatus = (status: OwnerStatusId) => {
    setProfile((prev) => {
      const exists = prev.ownerStatuses.includes(status);
      return {
        ...prev,
        ownerStatuses: exists
          ? prev.ownerStatuses.filter((item) => item !== status)
          : [...prev.ownerStatuses, status],
      };
    });
  };

  const handleRevertEdits = () => {
    if (!lastExtractedProfile) return;
    setProfile({
      ...lastExtractedProfile,
      ownerStatuses: [...lastExtractedProfile.ownerStatuses],
    });
  };

  const handleClearText = () => {
    setDescription('');
    setActivePresetId(null);
    setAnalyzeError(null);
    setLastRedaction(null);
    textareaRef.current?.focus();
  };

  const handleResetSession = () => {
    setDescription('');
    setActivePresetId(null);
    setProfile({ ...EMPTY_PROFILE, ownerStatuses: [] });
    setLastExtractedProfile(null);
    setInferredFields([]);
    setHasAnalyzed(false);
    setIsAnalyzing(false);
    setAnalyzeError(null);
    setLastRedaction(null);
    setIsConfirmed(false);
    setMatchError(null);
    setMatchResult(null);
    setCurrentSlide(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 180);
  };

  const handleGrantUpdated = (updated: CachedGrant) => {
    setCachedGrants((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item))
    );
  };

  return (
    <div
      id="top"
      className="flex min-h-screen flex-col bg-slate-50 text-slate-900"
    >
      <Header
        onNewAnalysis={handleResetSession}
        onOpenScorecard={() => setIsScorecardOpen(true)}
        hasSessionData={hasSessionData}
        hasAnalyzed={hasAnalyzed}
        hasShortlist={matchResult !== null}
      />

      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-10 sm:py-12">
        {/* Wizard Stepper / Toggle Bar */}
        <nav aria-label="Wizard Steps" className="mb-8 flex items-center justify-center gap-2 sm:gap-4 border-b border-slate-200 pb-5">
          {[
            { step: 1, label: 'Intake' },
            { step: 2, label: 'Profile', enabled: hasAnalyzed },
            { step: 3, label: 'Shortlist', enabled: matchResult !== null || isConfirmed },
          ].map((item) => {
            const active = currentSlide === item.step;
            const unlocked = item.step === 1 || (item.step === 2 && hasAnalyzed) || (item.step === 3 && (matchResult !== null || isConfirmed));
            return (
              <button
                key={item.step}
                type="button"
                disabled={!unlocked}
                onClick={() => setCurrentSlide(item.step as 1 | 2 | 3)}
                className={`flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium transition-colors rounded-lg cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white shadow-xs'
                    : unlocked
                    ? 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-900'
                    : 'text-slate-400 cursor-not-allowed opacity-50'
                }`}
              >
                <span className={`flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${active ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-700'}`}>
                  {item.step}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {currentSlide === 1 && (
          <IntakePanel
            variant="hero"
            description={description}
            activePresetId={activePresetId}
            textareaRef={textareaRef}
            isAnalyzing={isAnalyzing}
            analyzeError={analyzeError}
            lastRedaction={lastRedaction}
            onDescriptionChange={handleDescriptionChange}
            onSelectPreset={handleSelectPreset}
            onAnalyze={handleAnalyze}
            onClear={handleClearText}
            onStartManualEntry={handleStartManualEntry}
          />
        )}

        {currentSlide === 2 && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setCurrentSlide(1)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <span>← Back to Intake</span>
              </button>
            </div>
            <ProfileCard
              profile={profile}
              inferredFields={inferredFields}
              sbaStandards={sbaStandards}
              hasAnalyzed={hasAnalyzed}
              isConfirmed={isConfirmed}
              hasUnsavedEdits={hasUnsavedEdits}
              onUpdateField={handleUpdateField}
              onToggleOwnerStatus={handleToggleOwnerStatus}
              onConfirmAndMatch={handleConfirmAndMatch}
              onEdit={() => setIsConfirmed(false)}
              onRevertEdits={handleRevertEdits}
              onStartManualEntry={handleStartManualEntry}
            />
          </div>
        )}

        {currentSlide === 3 && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setCurrentSlide(2)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <span>← Back to Profile</span>
              </button>
            </div>
            <ShortlistSection
              result={matchResult}
              matchError={matchError}
              onRetry={handleConfirmAndMatch}
              onOpenScorecard={() => setIsScorecardOpen(true)}
            />
          </div>
        )}
      </main>

      <PrivacyFooter
        hasSessionData={hasSessionData}
        onClearSession={handleResetSession}
        onOpenScorecard={() => setIsScorecardOpen(true)}
      />

      <ScorecardModal
        isOpen={isScorecardOpen}
        onClose={() => setIsScorecardOpen(false)}
        cachedGrants={cachedGrants}
        cacheMetadata={cacheMetadata}
        onGrantUpdated={handleGrantUpdated}
      />
    </div>
  );
}
