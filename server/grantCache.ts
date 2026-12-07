import fs from 'fs';
import path from 'path';
import { Type } from '@google/genai';
import type {
  CachedGrant,
  GrantChecklist,
  GrantPassage,
  SbaStandardsMap,
} from '../src/types/business.ts';
import { generateStructuredContent } from './geminiClient.ts';

interface RawGrantRecord {
  id: string;
  title: string;
  agency: string;
  opportunity_number: string;
  award_ceiling: number | null;
  close_date: string | null;
  url: string;
  assistance_listings?: Array<Record<string, unknown>>;
  applicant_types: { id: string; description: string }[];
  checklist: GrantChecklist;
  passages: GrantPassage[];
}

interface Search2Hit {
  id?: string | number;
  number?: string;
  title?: string;
  agency?: string;
  agencyCode?: string;
  openDate?: string;
  closeDate?: string;
}

export interface RefreshGrantsResult {
  grants: CachedGrant[];
  addedCount: number;
  totalCount: number;
  lastUpdated: string;
}

const GRANTS_GOV_SEARCH2_URL = 'https://api.grants.gov/v1/api/search2';
const GRANTS_GOV_FETCH_OPPORTUNITY_URL = 'https://api.grants.gov/v1/api/fetchOpportunity';
const MAX_NEW_GRANTS_PER_REFRESH = 35;

const APPLICANT_TYPE_TO_ENTITY_TYPES: Record<string, string[]> = {
  '00': ['State Government'],
  '01': ['County Government'],
  '02': ['City/Township Government'],
  '04': ['Special District Government'],
  '05': ['Independent School District'],
  '06': ['Public Higher Education'],
  '07': ['Federally Recognized Tribal Government'],
  '08': ['Public Housing Authority'],
  '11': ['Tribal Organization'],
  '12': ['Nonprofit (501(c)(3))'],
  '13': ['Nonprofit'],
  '20': ['Private Higher Education'],
  '21': ['Individual'],
  '22': ['For-Profit'],
  '23': ['Small Business'],
  '99': [
    'State Government',
    'County Government',
    'City/Township Government',
    'Special District Government',
    'Independent School District',
    'Public Higher Education',
    'Federally Recognized Tribal Government',
    'Public Housing Authority',
    'Tribal Organization',
    'Nonprofit (501(c)(3))',
    'Nonprofit',
    'Private Higher Education',
    'For-Profit',
    'Small Business',
  ],
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanGrantsGovHtmlText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const stripped = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(stripped);
}

function splitSentences(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/[^.!?]+(?:[.!?]+|$)/g);
  if (!matches) return [];
  return matches.map((s) => s.trim()).filter((s) => s.length > 0);
}

function buildPassagesFromSynopsis(synopsisDesc: string): GrantPassage[] {
  if (!synopsisDesc) return [];
  const sentences = splitSentences(synopsisDesc);
  if (sentences.length === 0) {
    return [{ id: 'p1', text: synopsisDesc.slice(0, 1500) }];
  }

  const passages: GrantPassage[] = [];
  let buffer = '';
  for (const sentence of sentences) {
    if (passages.length >= 15) break;
    if (!buffer) {
      buffer = sentence;
    } else if (buffer.length + 1 + sentence.length <= 500) {
      buffer = `${buffer} ${sentence}`;
    } else {
      passages.push({ id: `p${passages.length + 1}`, text: buffer });
      buffer = sentence;
    }
  }
  if (buffer && passages.length < 15) {
    passages.push({ id: `p${passages.length + 1}`, text: buffer });
  }
  return passages;
}

function isGrantExpired(closeDate: string | null | undefined, nowMs = Date.now()): boolean {
  if (!closeDate || !closeDate.trim()) return false;
  const timestamp = Date.parse(closeDate);
  if (Number.isNaN(timestamp)) return false;
  return timestamp < nowMs;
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

function normalizeAgencyDisplay(rawGrant: RawGrantRecord): string {
  const cleaned = (rawGrant.agency || '').replace(/\s+/g, ' ').trim();
  const opp = (rawGrant.opportunity_number || '').toUpperCase();
  const title = rawGrant.title || '';
  const passagePreview = (rawGrant.passages || [])
    .slice(0, 2)
    .map((p) => p.text)
    .join(' ');

  // Preserve clean institutional agency names directly
  if (
    /National Institutes of Health|Department of |National Science Foundation|DOS-AUS|Headquarters/i.test(
      cleaned
    )
  ) {
    if (cleaned === 'DOS-AUS') return 'U.S. Department of State (Mission Australia)';
    return cleaned;
  }

  // Some Grants.gov records place a grantor contact name in the agency field; clarify agency from notice metadata
  if (/Food and Drug Administration|\bFDA\b|Vet-LIRN|NARMS|RFA-FD/i.test(`${title} ${opp} ${passagePreview}`)) {
    return `U.S. Food and Drug Administration (${cleaned})`;
  }
  if (/DEVCOM|US Army|Combat Capabilities/i.test(`${title} ${opp} ${passagePreview}`)) {
    return `U.S. Army DEVCOM (${cleaned})`;
  }
  if (/ARO|W911NF/i.test(`${title} ${opp} ${passagePreview}`)) {
    return `U.S. Army Research Office (${cleaned})`;
  }
  if (/Defense Security Cooperation|DSCU|HQ0034/i.test(`${title} ${opp} ${passagePreview}`)) {
    return `Defense Security Cooperation Agency (${cleaned})`;
  }
  if (/EDA|Economic Development/i.test(`${title} ${opp} ${passagePreview}`)) {
    return `Economic Development Administration (${cleaned})`;
  }

  return cleaned || 'Federal Granting Agency';
}

function sanitizeGrantsUrl(url: string, id: string): string {
  try {
    const parsed = new URL(url);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname.endsWith('grants.gov')
    ) {
      return parsed.toString();
    }
  } catch {
    // Fall back to canonical Grants.gov detail URL
  }
  return `https://www.grants.gov/search-results-detail/${encodeURIComponent(id)}`;
}

function toCachedGrant(grant: RawGrantRecord, loadedTimestamp: string): CachedGrant {
  return {
    ...grant,
    id: String(grant.id),
    displayTitle: decodeHtmlEntities(grant.title || ''),
    displayAgency: normalizeAgencyDisplay(grant),
    url: sanitizeGrantsUrl(grant.url, String(grant.id)),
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
    // Preserve indexed passages verbatim for exact evidence grounding
    passages: Array.isArray(grant.passages) ? grant.passages : [],
    cachedAt: loadedTimestamp,
  };
}

function toRawGrantRecord(grant: RawGrantRecord | CachedGrant): RawGrantRecord {
  return {
    id: String(grant.id),
    title: grant.title,
    agency: grant.agency,
    opportunity_number: grant.opportunity_number,
    award_ceiling: grant.award_ceiling ?? null,
    close_date: grant.close_date ?? null,
    url: sanitizeGrantsUrl(grant.url, String(grant.id)),
    ...(Array.isArray(grant.assistance_listings)
      ? { assistance_listings: grant.assistance_listings }
      : {}),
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
      owner_status_preferences: Array.isArray(grant.checklist?.owner_status_preferences)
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

function normalizeFetchedOpportunity(
  raw: unknown,
  fallbackId: string,
  fallbackHit?: Search2Hit
): RawGrantRecord | null {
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
  const title = cleanGrantsGovHtmlText(String(rawTitle));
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
  const agency = cleanGrantsGovHtmlText(String(rawAgency)) || 'Federal Granting Agency';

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

  const applicantTypes: { id: string; description: string }[] = [];
  const entityTypesSet = new Set<string>();

  for (const item of rawApplicantTypes) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const rawCode = String(entry.id ?? '').trim();
    const paddedCode = /^\d{1,2}$/.test(rawCode) ? rawCode.padStart(2, '0') : rawCode;
    const description = String(entry.description ?? '').trim();

    if (paddedCode) {
      const mapped = APPLICANT_TYPE_TO_ENTITY_TYPES[paddedCode] || [];
      applicantTypes.push({
        id: paddedCode,
        description: description || mapped[0] || paddedCode,
      });
      for (const entityLabel of mapped) {
        entityTypesSet.add(entityLabel);
      }
    }
  }

  const rawSynopsisDesc = String(synopsis.synopsisDesc ?? data.synopsisDesc ?? '');
  const synopsisDesc = cleanGrantsGovHtmlText(rawSynopsisDesc);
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
    : [];

  const assistanceListings = rawCfdas
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => ({ ...c }));

  return {
    id,
    title,
    agency,
    opportunity_number: opportunityNumber,
    award_ceiling: awardCeiling,
    close_date: closeDate,
    url: `https://www.grants.gov/search-results-detail/${encodeURIComponent(id)}`,
    assistance_listings: assistanceListings,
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
    passages: buildPassagesFromSynopsis(synopsisDesc),
  };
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

let cachedGrants: CachedGrant[] | null = null;
let cachedSbaStandards: SbaStandardsMap | null = null;
let cacheLoadedAt: string | null = null;
let lastGrantsMtimeMs = 0;
let inMemoryOverride = false;
let refreshInFlight: Promise<RefreshGrantsResult> | null = null;

function loadAssetsOnce(): void {
  const grantsPath = path.resolve(
    process.cwd(),
    'public/cached_grants.json'
  );
  const sbaPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/sba_size_standards_1d23e747.json'
  );

  if (inMemoryOverride && cachedGrants && cachedSbaStandards) {
    return;
  }

  try {
    const stats = fs.statSync(grantsPath);
    if (cachedGrants && cachedSbaStandards && stats.mtimeMs === lastGrantsMtimeMs) {
      return;
    }
    lastGrantsMtimeMs = stats.mtimeMs;
  } catch {
    if (cachedGrants && cachedSbaStandards) return;
  }

  const rawGrants = JSON.parse(
    fs.readFileSync(grantsPath, 'utf8')
  ) as RawGrantRecord[];

  const rawSba = JSON.parse(
    fs.readFileSync(sbaPath, 'utf8')
  ) as SbaStandardsMap;

  const loadedTimestamp = new Date().toISOString();

  cachedGrants = rawGrants.map((grant) => toCachedGrant(grant, loadedTimestamp));
  cachedSbaStandards = rawSba;
  cacheLoadedAt = loadedTimestamp;
}

export function getCachedGrants(): CachedGrant[] {
  loadAssetsOnce();
  return cachedGrants!;
}

export function getSbaStandards(): SbaStandardsMap {
  loadAssetsOnce();
  return cachedSbaStandards!;
}

export function getCacheMetadata() {
  const grants = getCachedGrants();
  const totalPassages = grants.reduce((sum, g) => sum + g.passages.length, 0);
  const noticesWithDisqualifiers = grants.filter(
    (g) => g.checklist.disqualifiers.length > 0
  ).length;
  const noticesWithOwnerPreferences = grants.filter(
    (g) => g.checklist.owner_status_preferences.length > 0
  ).length;

  return {
    cachedNoticesCount: grants.length,
    totalPassagesCount: totalPassages,
    avgPassagesPerNotice: Number((totalPassages / Math.max(grants.length, 1)).toFixed(1)),
    noticesWithDisqualifiers,
    noticesWithOwnerPreferences,
    cacheLoadedAt: cacheLoadedAt ?? new Date().toISOString(),
    reParsedOnSearch: false,
  };
}

async function runRefreshGrantsFromGrantsGov(): Promise<RefreshGrantsResult> {
  loadAssetsOnce();
  const grantsPath = path.resolve(process.cwd(), 'public/cached_grants.json');
  const nowMs = Date.now();

  const grantMap = new Map<string, RawGrantRecord>();

  // Load current public/cached_grants.json into a Map keyed by String(grant.id)
  try {
    const fileGrants = JSON.parse(fs.readFileSync(grantsPath, 'utf8')) as RawGrantRecord[];
    if (Array.isArray(fileGrants)) {
      for (const grant of fileGrants) {
        if (!grant || grant.id === undefined || grant.id === null) continue;
        const key = String(grant.id);
        if (!isGrantExpired(grant.close_date, nowMs)) {
          grantMap.set(key, grant);
        }
      }
    }
  } catch (err) {
    console.warn('Unable to read public/cached_grants.json during refresh; seeding from memory:', err);
  }

  // Also preserve any in-memory grants from prior refreshes on read-only environments
  if (inMemoryOverride && Array.isArray(cachedGrants)) {
    for (const grant of cachedGrants) {
      const key = String(grant.id);
      if (!grantMap.has(key) && !isGrantExpired(grant.close_date, nowMs)) {
        grantMap.set(key, toRawGrantRecord(grant));
      }
    }
  }

  // Query Grants.gov search2 from the server to avoid browser CORS restrictions
  const searchRes = await fetchWithTimeout(
    GRANTS_GOV_SEARCH2_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        rows: 250,
        oppStatuses: 'posted',
        sortBy: 'openDate|desc',
      }),
    },
    15000
  );

  if (!searchRes.ok) {
    throw new Error(`Grants.gov search2 returned HTTP ${searchRes.status}`);
  }

  const searchJson = (await searchRes.json()) as Record<string, any>;
  const oppHits: Search2Hit[] = Array.isArray(searchJson?.data?.oppHits)
    ? searchJson.data.oppHits
    : Array.isArray(searchJson?.oppHits)
    ? searchJson.oppHits
    : [];

  const candidateHits = oppHits
    .filter((hit) => {
      if (!hit || hit.id === null || hit.id === undefined) return false;
      const idStr = String(hit.id).trim();
      if (!idStr || grantMap.has(idStr)) return false;
      const numericId = Number(idStr);
      if (!Number.isInteger(numericId) || numericId <= 0) return false;
      if (hit.closeDate && isGrantExpired(hit.closeDate, nowMs)) return false;
      return true;
    })
    .slice(0, MAX_NEW_GRANTS_PER_REFRESH);

  let addedCount = 0;

  // Fetch opportunity details in bounded batches of 8
  const BATCH_SIZE = 8;
  for (let i = 0; i < candidateHits.length; i += BATCH_SIZE) {
    const batch = candidateHits.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map(async (hit) => {
        const idStr = String(hit.id).trim();
        const oppRes = await fetchWithTimeout(
          GRANTS_GOV_FETCH_OPPORTUNITY_URL,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ opportunityId: Number(hit.id) }),
          },
          10000
        );
        if (!oppRes.ok) return null;
        const oppJson = await oppRes.json();
        const normalized = normalizeFetchedOpportunity(oppJson, idStr, hit);
        if (!normalized || isGrantExpired(normalized.close_date, nowMs)) return null;
        return normalized;
      })
    );

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled' && outcome.value) {
        const grant = outcome.value;
        if (!grantMap.has(grant.id)) {
          grantMap.set(grant.id, grant);
          addedCount += 1;
        }
      }
    }
  }

  const mergedRawGrants = Array.from(grantMap.values());
  const lastUpdated = new Date().toISOString();

  // Persist merged grant array back to public/cached_grants.json; keep in-memory cache if FS is read-only
  try {
    fs.writeFileSync(grantsPath, JSON.stringify(mergedRawGrants, null, 2), 'utf8');
    lastGrantsMtimeMs = fs.statSync(grantsPath).mtimeMs;
    inMemoryOverride = false;
  } catch (err) {
    console.warn('Could not persist public/cached_grants.json (read-only environment); keeping refreshed list in memory:', err);
    inMemoryOverride = true;
  }

  cachedGrants = mergedRawGrants.map((grant) => toCachedGrant(grant, lastUpdated));
  cacheLoadedAt = lastUpdated;

  return {
    grants: cachedGrants,
    addedCount,
    totalCount: cachedGrants.length,
    lastUpdated,
  };
}

export async function refreshGrantsFromGrantsGov(): Promise<RefreshGrantsResult> {
  if (!refreshInFlight) {
    refreshInFlight = runRefreshGrantsFromGrantsGov().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/**
 * Re-extracts a single notice's structured JSON checklist from its indexed passages
 * via Gemini and updates the in-memory cache so subsequent searches read from cache.
 */
export async function extractChecklistForGrantId(
  grantId: string
): Promise<CachedGrant | null> {
  const grants = getCachedGrants();
  const index = grants.findIndex((g) => g.id === grantId);
  if (index === -1) return null;

  const target = grants[index];

  const prompt = [
    `Notice Title: ${target.displayTitle}`,
    `Agency: ${target.displayAgency}`,
    `Opportunity Number: ${target.opportunity_number}`,
    `Applicant Types Metadata: ${target.applicant_types.map((a) => a.description).join('; ')}`,
    `Indexed Passages:`,
    ...target.passages.map((p) => `[${p.id}] ${p.text}`),
  ].join('\n');

  const response = await generateStructuredContent({
    contents: prompt,
    config: {
        systemInstruction:
          'You extract structured federal grant eligibility checklists strictly from the provided Grants.gov notice metadata and indexed passages. Never invent limits, states, or NAICS codes not explicitly stated in the notice. Return valid JSON matching the schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            entity_types: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            max_employees: {
              type: Type.INTEGER,
              nullable: true,
            },
            max_revenue_usd: {
              type: Type.NUMBER,
              nullable: true,
            },
            eligible_states: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            naics_codes: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            owner_status_preferences: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            scoring_priorities: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            disqualifiers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: [
            'entity_types',
            'eligible_states',
            'naics_codes',
            'owner_status_preferences',
            'scoring_priorities',
            'disqualifiers',
          ],
        },
      },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<GrantChecklist>;

  const updatedGrant: CachedGrant = {
    ...target,
    checklist: {
      entity_types: Array.isArray(parsed.entity_types)
        ? parsed.entity_types
        : target.checklist.entity_types,
      max_employees:
        typeof parsed.max_employees === 'number' ? parsed.max_employees : null,
      max_revenue_usd:
        typeof parsed.max_revenue_usd === 'number' ? parsed.max_revenue_usd : null,
      eligible_states:
        Array.isArray(parsed.eligible_states) && parsed.eligible_states.length > 0
          ? parsed.eligible_states
          : ['ALL'],
      naics_codes: Array.isArray(parsed.naics_codes) ? parsed.naics_codes : [],
      owner_status_preferences: Array.isArray(parsed.owner_status_preferences)
        ? parsed.owner_status_preferences
        : [],
      scoring_priorities: Array.isArray(parsed.scoring_priorities)
        ? parsed.scoring_priorities
        : [],
      disqualifiers: Array.isArray(parsed.disqualifiers)
        ? parsed.disqualifiers
        : [],
    },
    cachedAt: new Date().toISOString(),
  };

  grants[index] = updatedGrant;
  return updatedGrant;
}
