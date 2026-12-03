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
  applicant_types: { id: string; description: string }[];
  checklist: GrantChecklist;
  passages: GrantPassage[];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAgencyDisplay(rawGrant: RawGrantRecord): string {
  const cleaned = rawGrant.agency.replace(/\s+/g, ' ').trim();
  const opp = (rawGrant.opportunity_number || '').toUpperCase();
  const title = rawGrant.title || '';
  const passagePreview = rawGrant.passages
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

let cachedGrants: CachedGrant[] | null = null;
let cachedSbaStandards: SbaStandardsMap | null = null;
let cacheLoadedAt: string | null = null;
let lastGrantsMtimeMs = 0;

function loadAssetsOnce(): void {
  const grantsPath = path.resolve(
    process.cwd(),
    'public/cached_grants.json'
  );
  const sbaPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/sba_size_standards_1d23e747.json'
  );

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

  cachedGrants = rawGrants.map((grant) => ({
    ...grant,
    displayTitle: decodeHtmlEntities(grant.title),
    displayAgency: normalizeAgencyDisplay(grant),
    url: sanitizeGrantsUrl(grant.url, grant.id),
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
      eligible_states: Array.isArray(grant.checklist?.eligible_states)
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
  }));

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
