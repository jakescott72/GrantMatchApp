import type { CachedGrant, GrantApplicantType } from '../types/business';

export const DELTA_STORAGE_KEY = 'grantmatch_daily_delta_v1';
export const LAST_SYNC_STORAGE_KEY = 'grantmatch_last_sync_ts';
const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_NEW_GRANTS_PER_SYNC = 25;

const SEARCH2_URL = 'https://api.grants.gov/v1/api/search2';
const FETCH_OPPORTUNITY_URL = 'https://api.grants.gov/v1/api/fetchOpportunity';

const APPLICANT_TYPE_MAP: Record<string, string> = {
  '22': 'For-Profit',
  '23': 'Small Business',
  '06': 'Public Higher Education',
  '20': 'Private Higher Education',
  '12': 'Nonprofit',
  '13': 'Nonprofit',
  '00': 'State Government',
  '01': 'County Government',
  '02': 'City/Township Government',
  '07': 'Tribal',
  '11': 'Tribal',
};

interface Search2Hit {
  id?: string | number;
  number?: string;
  title?: string;
  agency?: string;
  agencyCode?: string;
  openDate?: string;
  closeDate?: string;
}

let syncInFlight: Promise<CachedGrant[]> | null = null;

export function isGrantExpired(closeDate: string | null | undefined): boolean {
  if (!closeDate || !closeDate.trim()) return false;
  const timestamp = Date.parse(closeDate);
  if (Number.isNaN(timestamp)) return false;
  return timestamp < Date.now();
}

function decodeAndCleanText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentences(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/[^.!?]+(?:[.!?]+|$)/g);
  if (!matches) return [];
  return matches
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseAwardCeiling(rawCeiling: unknown): number | null {
  if (rawCeiling === null || rawCeiling === undefined) return null;
  if (typeof rawCeiling === 'number') {
    return Number.isFinite(rawCeiling) ? rawCeiling : null;
  }
  if (typeof rawCeiling === 'string') {
    const trimmed = rawCeiling.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') return null;
    const cleaned = trimmed.replace(/[$,\s]/g, '');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeCloseDate(rawDate: unknown): string | null {
  if (typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return null;
  return trimmed;
}

export function ensureGrantShape(grant: CachedGrant): CachedGrant {
  return {
    ...grant,
    id: String(grant.id),
    title: grant.title || grant.displayTitle || 'Untitled Opportunity',
    displayTitle: grant.displayTitle || grant.title || 'Untitled Opportunity',
    agency: grant.agency || grant.displayAgency || 'Federal Granting Agency',
    displayAgency: grant.displayAgency || grant.agency || 'Federal Granting Agency',
    opportunity_number: grant.opportunity_number || '',
    award_ceiling:
      typeof grant.award_ceiling === 'number' && Number.isFinite(grant.award_ceiling)
        ? grant.award_ceiling
        : null,
    close_date: grant.close_date ?? null,
    url: grant.url || `https://www.grants.gov/search-results-detail/${encodeURIComponent(String(grant.id))}`,
    applicant_types: Array.isArray(grant.applicant_types) ? grant.applicant_types : [],
    checklist: {
      entity_types: Array.isArray(grant.checklist?.entity_types)
        ? grant.checklist.entity_types
        : [],
      max_employees:
        typeof grant.checklist?.max_employees === 'number'
          ? grant.checklist.max_employees
          : null,
      max_revenue_usd:
        typeof grant.checklist?.max_revenue_usd === 'number'
          ? grant.checklist.max_revenue_usd
          : null,
      eligible_states:
        Array.isArray(grant.checklist?.eligible_states) &&
        grant.checklist.eligible_states.length > 0
          ? grant.checklist.eligible_states
          : ['ALL'],
      naics_codes: Array.isArray(grant.checklist?.naics_codes)
        ? grant.checklist.naics_codes
        : [],
      owner_status_preferences: Array.isArray(
        grant.checklist?.owner_status_preferences
      )
        ? grant.checklist.owner_status_preferences
        : [],
      scoring_priorities: Array.isArray(grant.checklist?.scoring_priorities)
        ? grant.checklist.scoring_priorities
        : [],
      disqualifiers: Array.isArray(grant.checklist?.disqualifiers)
        ? grant.checklist.disqualifiers
        : [],
    },
    passages: Array.isArray(grant.passages) ? grant.passages : [],
  };
}

export function mergeAndDedupeGrants(
  baseGrants: CachedGrant[],
  deltaGrants: CachedGrant[]
): CachedGrant[] {
  const byId = new Map<string, CachedGrant>();

  for (const grant of baseGrants) {
    if (!grant || !grant.id) continue;
    const id = String(grant.id);
    if (isGrantExpired(grant.close_date)) continue;
    if (!byId.has(id)) {
      byId.set(id, ensureGrantShape(grant));
    }
  }

  for (const grant of deltaGrants) {
    if (!grant || !grant.id) continue;
    const id = String(grant.id);
    if (isGrantExpired(grant.close_date)) continue;
    if (!byId.has(id)) {
      byId.set(id, ensureGrantShape(grant));
    }
  }

  return Array.from(byId.values());
}

export function loadDailyDeltaFromStorage(): CachedGrant[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(DELTA_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CachedGrant => Boolean(item && item.id))
      .filter((item) => !isGrantExpired(item.close_date))
      .map(ensureGrantShape);
  } catch {
    return [];
  }
}

function saveDailyDeltaToStorage(grants: CachedGrant[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const valid = grants.filter((g) => g && g.id && !isGrantExpired(g.close_date));
    window.localStorage.setItem(DELTA_STORAGE_KEY, JSON.stringify(valid));
  } catch {
    // Ignore storage quota or private-mode errors silently
  }
}

function isSyncDue(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const rawTs = window.localStorage.getItem(LAST_SYNC_STORAGE_KEY);
    if (!rawTs) return true;
    const parsedTs = Number(rawTs);
    if (!Number.isFinite(parsedTs) || parsedTs <= 0) return true;
    return Date.now() - parsedTs > SYNC_INTERVAL_MS;
  } catch {
    return false;
  }
}

function markSyncTimestamp(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(LAST_SYNC_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore storage errors silently
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeGrantsGovOpportunity(
  raw: unknown,
  fallbackId: string,
  fallbackHit?: Search2Hit
): CachedGrant | null {
  if (!raw || typeof raw !== 'object') return null;

  const root = raw as Record<string, any>;
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, any>;
  const synopsis = (data.synopsis && typeof data.synopsis === 'object' ? data.synopsis : {}) as Record<string, any>;

  const id = String(data.id ?? fallbackHit?.id ?? fallbackId).trim();
  if (!id) return null;

  const rawTitle =
    data.opportunityTitle ||
    synopsis.opportunityTitle ||
    data.title ||
    fallbackHit?.title ||
    '';
  const title = decodeAndCleanText(String(rawTitle));
  if (!title) return null;

  const rawAgency =
    data.agencyDetails?.agencyName ||
    synopsis.agencyName ||
    data.topAgencyDetails?.agencyName ||
    fallbackHit?.agency ||
    data.owningAgencyCode ||
    synopsis.agencyCode ||
    fallbackHit?.agencyCode ||
    'Federal Granting Agency';
  const agency = decodeAndCleanText(String(rawAgency));

  const opportunityNumber = String(
    data.opportunityNumber ??
      data.number ??
      synopsis.opportunityNumber ??
      fallbackHit?.number ??
      ''
  ).trim();

  const awardCeiling = parseAwardCeiling(synopsis.awardCeiling ?? data.awardCeiling);
  const closeDate =
    normalizeCloseDate(synopsis.responseDate) ??
    normalizeCloseDate(data.closeDate) ??
    normalizeCloseDate(fallbackHit?.closeDate);

  const rawApplicantTypes: unknown[] = Array.isArray(synopsis.applicantTypes)
    ? synopsis.applicantTypes
    : [];

  const applicantTypes: GrantApplicantType[] = [];
  const entityTypesSet = new Set<string>();

  for (const item of rawApplicantTypes) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const rawCode = String(entry.id ?? '').trim();
    const paddedCode =
      /^\d{1,2}$/.test(rawCode) ? rawCode.padStart(2, '0') : rawCode;
    const description = String(entry.description ?? '').trim();

    if (paddedCode) {
      applicantTypes.push({
        id: paddedCode,
        description: description || APPLICANT_TYPE_MAP[paddedCode] || paddedCode,
      });
      const mapped = APPLICANT_TYPE_MAP[paddedCode];
      if (mapped) {
        entityTypesSet.add(mapped);
      }
    }
  }

  const rawSynopsisDesc = String(
    synopsis.synopsisDesc ?? data.synopsisDesc ?? ''
  );
  const synopsisDesc = decodeAndCleanText(rawSynopsisDesc);
  const sentences = splitSentences(synopsisDesc);

  const scoringPriorities =
    sentences.length > 0
      ? sentences.slice(0, 3)
      : synopsisDesc
      ? [synopsisDesc.slice(0, 400)]
      : [];

  const disqualifiers = sentences.filter((sentence) => {
    const lower = sentence.toLowerCase();
    return lower.includes('not eligible') || lower.includes('ineligible');
  });

  const rawCfdas = Array.isArray(data.cfdas)
    ? data.cfdas
    : Array.isArray(synopsis.cfdas)
    ? synopsis.cfdas
    : undefined;

  const assistanceListings = rawCfdas
    ? rawCfdas
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => ({ ...c }))
    : undefined;

  return {
    id,
    title,
    displayTitle: title,
    agency,
    displayAgency: agency,
    opportunity_number: opportunityNumber,
    award_ceiling: awardCeiling,
    close_date: closeDate,
    url: `https://www.grants.gov/search-results-detail/${id}`,
    ...(assistanceListings ? { assistance_listings: assistanceListings } : {}),
    applicant_types: applicantTypes,
    checklist: {
      entity_types: Array.from(entityTypesSet),
      max_employees: null,
      max_revenue_usd: null,
      eligible_states: ['ALL'],
      naics_codes: [],
      owner_status_preferences: [],
      scoring_priorities: scoringPriorities,
      disqualifiers,
    },
    passages: synopsisDesc
      ? [{ id: 'p1', text: synopsisDesc.slice(0, 1500) }]
      : [],
    cachedAt: new Date().toISOString(),
  };
}

async function runGrantsGovSync(existingIds: Set<string>): Promise<CachedGrant[]> {
  try {
    const searchRes = await fetchWithTimeout(
      SEARCH2_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: 250,
          oppStatuses: 'posted',
          sortBy: 'openDate|desc',
        }),
      },
      8000
    );

    if (!searchRes.ok) {
      return [];
    }

    const searchJson = (await searchRes.json()) as Record<string, any>;
    const oppHits: Search2Hit[] = Array.isArray(searchJson?.data?.oppHits)
      ? searchJson.data.oppHits
      : Array.isArray(searchJson?.oppHits)
      ? searchJson.oppHits
      : [];

    if (oppHits.length === 0) {
      markSyncTimestamp();
      return [];
    }

    const existingDelta = loadDailyDeltaFromStorage();
    const knownIds = new Set<string>(existingIds);
    for (const d of existingDelta) {
      knownIds.add(String(d.id));
    }

    const newHits = oppHits
      .filter((hit) => {
        if (!hit || hit.id === null || hit.id === undefined) return false;
        const idStr = String(hit.id).trim();
        if (!idStr || knownIds.has(idStr)) return false;
        const numericId = Number(idStr);
        if (!Number.isFinite(numericId) || numericId <= 0) return false;
        if (hit.closeDate && isGrantExpired(hit.closeDate)) return false;
        return true;
      })
      .slice(0, MAX_NEW_GRANTS_PER_SYNC);

    if (newHits.length === 0) {
      saveDailyDeltaToStorage(existingDelta);
      markSyncTimestamp();
      return [];
    }

    const settled = await Promise.allSettled(
      newHits.map(async (hit) => {
        const idStr = String(hit.id).trim();
        const oppRes = await fetchWithTimeout(
          FETCH_OPPORTUNITY_URL,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ opportunityId: Number(idStr) }),
          },
          6000
        );
        if (!oppRes.ok) return null;
        const oppJson = await oppRes.json();
        const normalized = normalizeGrantsGovOpportunity(oppJson, idStr, hit);
        if (!normalized || isGrantExpired(normalized.close_date)) return null;
        return normalized;
      })
    );

    const newlyFetched: CachedGrant[] = [];
    for (const result of settled) {
      if (result.status === 'fulfilled' && result.value) {
        newlyFetched.push(result.value);
      }
    }

    const mergedDelta = mergeAndDedupeGrants(existingDelta, newlyFetched);
    saveDailyDeltaToStorage(mergedDelta);
    markSyncTimestamp();

    return newlyFetched;
  } catch {
    // Silent failure on CORS block, rate limit, timeout, or offline mode
    return [];
  }
}

export function syncGrantsGovDeltaIfDue(
  existingIds: Set<string>
): Promise<CachedGrant[]> {
  try {
    if (!isSyncDue()) {
      return Promise.resolve([]);
    }
    if (!syncInFlight) {
      syncInFlight = runGrantsGovSync(existingIds).finally(() => {
        syncInFlight = null;
      });
    }
    return syncInFlight;
  } catch {
    return Promise.resolve([]);
  }
}
