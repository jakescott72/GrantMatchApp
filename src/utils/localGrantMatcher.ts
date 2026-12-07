import type {
  BusinessProfile,
  CachedGrant,
  EligibilityTier,
  GrantMatchResult,
  MatchGrantsApiResponse,
  SbaCheckSummary,
  SbaStandardsMap,
  QuotedEvidence,
} from '../types/business';
import { runSmartLocalFallback } from './onDeviceAiEngine';

export function parseCurrencyNumber(raw: string): number | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

export function parseHeadcountNumber(raw: string): number | null {
  if (!raw || !raw.trim()) return null;
  const val = parseInt(raw.replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(val) ? val : null;
}

export function evaluateSbaSizeStandard(
  profile: BusinessProfile,
  sbaStandards: SbaStandardsMap
): SbaCheckSummary {
  const headcount = parseHeadcountNumber(profile.headcount);
  const revenue = parseCurrencyNumber(profile.annualRevenue);
  const standard = profile.naicsCode ? sbaStandards[profile.naicsCode] : undefined;

  if (standard) {
    if (standard.max_employees !== null) {
      const qualifies = headcount === null ? true : headcount <= standard.max_employees;
      return {
        qualifiesSmallBusiness: qualifies,
        naicsMatched: true,
        standardDescription: standard.description,
        thresholdLabel: `Up to ${standard.max_employees.toLocaleString('en-US')} employees (NAICS ${profile.naicsCode})`,
        exceededReason: qualifies
          ? null
          : `Headcount (${headcount?.toLocaleString('en-US')}) exceeds SBA limit of ${standard.max_employees.toLocaleString('en-US')} employees for NAICS ${profile.naicsCode}.`,
      };
    }
    if (standard.max_revenue_usd !== null) {
      const qualifies = revenue === null ? true : revenue <= standard.max_revenue_usd;
      return {
        qualifiesSmallBusiness: qualifies,
        naicsMatched: true,
        standardDescription: standard.description,
        thresholdLabel: `Up to $${standard.max_revenue_usd.toLocaleString('en-US')} annual revenue (NAICS ${profile.naicsCode})`,
        exceededReason: qualifies
          ? null
          : `Annual revenue ($${revenue?.toLocaleString('en-US')}) exceeds SBA limit of $${standard.max_revenue_usd.toLocaleString('en-US')} for NAICS ${profile.naicsCode}.`,
      };
    }
  }

  const DEFAULT_MAX_EMPLOYEES = 500;
  const DEFAULT_MAX_REVENUE = 47_000_000;
  const exceedsEmployees = headcount !== null && headcount > DEFAULT_MAX_EMPLOYEES;
  const exceedsRevenue = revenue !== null && revenue > DEFAULT_MAX_REVENUE;
  const qualifies = !exceedsEmployees && !exceedsRevenue;

  return {
    qualifiesSmallBusiness: qualifies,
    naicsMatched: false,
    standardDescription: profile.naicsTitle || 'General SBA Small Business Guideline',
    thresholdLabel: 'General SBA baseline (≤ 500 employees / ≤ $47M revenue)',
    exceededReason: qualifies
      ? null
      : exceedsEmployees
      ? `Headcount (${headcount?.toLocaleString('en-US')}) exceeds general 500-employee SBA small business threshold.`
      : `Annual revenue ($${revenue?.toLocaleString('en-US')}) exceeds general $47M SBA small business threshold.`,
  };
}

function parseCloseDateMs(closeDate: string | null): number | null {
  if (!closeDate) return null;
  const timestamp = Date.parse(closeDate);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function isEntityEligible(
  profile: BusinessProfile,
  grant: CachedGrant,
  qualifiesSmallBusiness: boolean
): boolean {
  const allowed = grant.checklist.entity_types.map((e) => e.toLowerCase());
  if (allowed.length === 0) return true;
  if (allowed.every((e) => e.includes('informational notice'))) return false;

  const allowsSmallBiz = allowed.some((e) => e.includes('small business'));
  const allowsForProfit = allowed.some(
    (e) => e.includes('for-profit') || e.includes('for profit') || e.includes('commercial')
  );
  const allowsNonprofit = allowed.some(
    (e) => e.includes('nonprofit') || e.includes('501(c)(3)')
  );

  if (profile.entityType === '501(c)(3) Nonprofit') {
    return allowsNonprofit;
  }
  if (!qualifiesSmallBusiness) {
    return allowsForProfit && !allowed.every((e) => e.includes('small business'));
  }
  return allowsSmallBiz || allowsForProfit;
}

function isStateEligible(profileState: string, grant: CachedGrant): boolean {
  const states = grant.checklist.eligible_states;
  if (!states || states.length === 0) return true;
  if (states.some((s) => s.toUpperCase() === 'ALL')) return true;
  if (!profileState) return true;
  return states.some((s) => s.toUpperCase() === profileState.toUpperCase());
}

function isForeignExclusion(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('non-domestic') ||
    lower.includes('foreign') ||
    lower.includes('non-u.s.') ||
    lower.includes('non-us') ||
    lower.includes('outside the united states') ||
    lower.includes('territory or possession') ||
    lower.includes('international organization')
  );
}

function isBrokenFragment(text: string): boolean {
  if (!text || typeof text !== 'string') return true;
  const lower = text.toLowerCase().trim();
  if (
    lower.startsWith('organizations are not eligible') ||
    lower.startsWith('entities are not eligible') ||
    lower.startsWith('are not eligible') ||
    lower.startsWith('is not eligible') ||
    lower.startsWith('foreign') ||
    lower.startsWith('non-domestic')
  ) {
    return true;
  }
  const words = text.trim().split(/\s+/);
  if (words.length < 4) return true;
  return false;
}

/**
 * Stage 1 — Hard Eligibility Filter (First Pass on All Grants)
 */
export function evaluateEligibility(
  profile: BusinessProfile,
  grant: CachedGrant,
  sbaCheck: SbaCheckSummary
): {
  eligibilityTier: EligibilityTier;
  disqualifyingReason: string | null;
  entityWarningReason: string | null;
} {
  const nowMs = Date.now();
  const closeMs = parseCloseDateMs(grant.close_date);
  if (closeMs !== null && closeMs < nowMs) {
    return {
      eligibilityTier: 'Not Eligible',
      disqualifyingReason: `Application deadline passed on ${grant.close_date}.`,
      entityWarningReason: null,
    };
  }

  if (!isStateEligible(profile.state, grant)) {
    return {
      eligibilityTier: 'Not Eligible',
      disqualifyingReason: `Restricted to ${grant.checklist.eligible_states.join(', ')}; applicant operates in ${profile.state || 'US'}.`,
      entityWarningReason: null,
    };
  }

  if (!isEntityEligible(profile, grant, sbaCheck.qualifiesSmallBusiness)) {
    return {
      eligibilityTier: 'Not Eligible',
      disqualifyingReason: !sbaCheck.qualifiesSmallBusiness
        ? `${sbaCheck.exceededReason || 'Exceeds SBA small business size standard.'}`
        : `Entity type "${profile.entityType}" is not in eligible applicant list.`,
      entityWarningReason: null,
    };
  }

  const headcount = parseHeadcountNumber(profile.headcount);
  if (
    grant.checklist.max_employees !== null &&
    headcount !== null &&
    headcount > grant.checklist.max_employees
  ) {
    return {
      eligibilityTier: 'Not Eligible',
      disqualifyingReason: `Headcount (${headcount}) exceeds grant max employee cap of ${grant.checklist.max_employees}.`,
      entityWarningReason: null,
    };
  }

  const revenue = parseCurrencyNumber(profile.annualRevenue);
  if (
    grant.checklist.max_revenue_usd !== null &&
    revenue !== null &&
    revenue > grant.checklist.max_revenue_usd
  ) {
    return {
      eligibilityTier: 'Not Eligible',
      disqualifyingReason: `Revenue ($${revenue}) exceeds grant max revenue cap of $${grant.checklist.max_revenue_usd}.`,
      entityWarningReason: null,
    };
  }

  // Surviving hard filters: Determine tier (Likely Eligible or Possibly Eligible)
  const allowedEntityTypes = (grant.checklist?.entity_types || []).map(e => e.toLowerCase());
  const allowsCommercialOrSmallBiz = 
    allowedEntityTypes.length === 0 || 
    allowedEntityTypes.some(e => 
      e.includes('small business') || 
      e.includes('for-profit') || 
      e.includes('for profit') || 
      e.includes('commercial') || 
      e.includes('unrestricted') || 
      e.includes('all') ||
      e.includes('llc') ||
      e.includes('corporation') ||
      e.includes('business')
    );

  const isForProfitOrBusiness = profile.entityType !== '501(c)(3) Nonprofit';
  const isNonprofit = profile.entityType === '501(c)(3) Nonprofit';

  const isUsBased = Boolean(profile.state && profile.state.trim().length > 0);
  const filteredDisqualifiers = (grant.checklist?.disqualifiers || []).filter(disq => {
    if (!disq || typeof disq !== 'string') return false;
    if (isUsBased && isForeignExclusion(disq)) return false;
    if (isBrokenFragment(disq)) return false;

    const lower = disq.toLowerCase();

    if (isForProfitOrBusiness) {
      if (
        lower.includes('higher education') ||
        lower.includes('university') ||
        lower.includes('universities') ||
        lower.includes('federal agency') ||
        lower.includes('federal agencies') ||
        lower.includes('government facility') ||
        lower.includes('government facilities') ||
        lower.includes('government organization') ||
        lower.includes('state government') ||
        lower.includes('individuals are not eligible') ||
        lower.includes('nonprofits are not eligible') ||
        lower.includes('nonprofit organizations are not eligible') ||
        lower.includes('ffrdc') ||
        lower.includes('national laboratory') ||
        lower.includes('uarc')
      ) {
        return false;
      }
    }

    if (isNonprofit) {
      if (
        lower.includes('for-profit') ||
        lower.includes('for profit') ||
        lower.includes('commercial entities') ||
        lower.includes('commercial organizations')
      ) {
        return false;
      }
    }

    return true;
  });
  const passagesText = (grant.passages || []).map(p => p.text).join(' ').toLowerCase();

  let genuineRestriction: string | null = null;
  for (const disq of filteredDisqualifiers) {
    const lower = disq.toLowerCase();
    if (isForProfitOrBusiness) {
      if (
        lower.includes('for-profit') ||
        lower.includes('for profit') ||
        lower.includes('commercial') ||
        lower.includes('lead applicant') ||
        lower.includes('subaward only') ||
        lower.includes('ihe only') ||
        lower.includes('nonprofit only') ||
        lower.includes('matching') ||
        lower.includes('cost share') ||
        lower.includes('previous awardees') ||
        lower.includes('concept paper') ||
        lower.includes('not eligible')
      ) {
        genuineRestriction = disq;
        break;
      }
    } else if (isNonprofit) {
      if (
        lower.includes('nonprofit only') ||
        lower.includes('nonprofits not eligible') ||
        lower.includes('matching') ||
        lower.includes('cost share') ||
        lower.includes('previous awardees') ||
        lower.includes('concept paper')
      ) {
        genuineRestriction = disq;
        break;
      }
    }
  }

  if (!genuineRestriction && isForProfitOrBusiness) {
    if (passagesText.includes('for-profit organizations are not eligible') || passagesText.includes('profit-making organizations are not eligible')) {
      genuineRestriction = 'For-profit organizations are not eligible as lead applicants.';
    }
  }

  let tier: EligibilityTier = 'Likely Eligible';
  let entityWarningReason: string | null = null;

  if (filteredDisqualifiers.length === 0) {
    tier = 'Likely Eligible';
    entityWarningReason = null;
  } else if (genuineRestriction) {
    tier = 'Possibly Eligible';
    entityWarningReason = genuineRestriction;
  } else if (!allowsCommercialOrSmallBiz) {
    tier = 'Possibly Eligible';
    entityWarningReason = `Notice entity types (${grant.checklist.entity_types.join(', ')}) do not explicitly list commercial or small business entities.`;
  } else {
    tier = 'Likely Eligible';
    entityWarningReason = null;
  }

  const hasOwnerPref = (grant.checklist?.owner_status_preferences || []).length > 0 && profile.ownerStatuses.length > 0;
  if (hasOwnerPref) {
    tier = 'Likely Eligible';
  }

  return {
    eligibilityTier: tier,
    disqualifyingReason: null,
    entityWarningReason,
  };
}

const CURATED_SECTOR_DICTIONARY: Record<string, string[]> = {
  aerospace: ["aerospace", "propulsion", "satellite", "orbital", "launch", "telemetry", "defense", "aviation", "spacecraft", "space"],
  food_bakery: ["bakery", "baked", "baking", "pastry", "bread", "food", "culinary", "catering", "restaurant", "beverage", "agriculture", "agricultural"],
  software_cyber: ["software", "cybersecurity", "cloud", "computing", "algorithms", "artificial", "intelligence", "digital", "data"],
  biotech_pharma: ["biomedical", "pharmaceutical", "clinical", "therapeutic", "drug", "biotech", "genomic", "diagnostic", "medical", "health"],
  manufacturing: ["manufacturing", "machining", "fabrication", "industrial", "hardware", "tooling", "assembly", "supply"],
  energy: ["solar", "clean", "renewable", "photovoltaic", "battery", "energy", "power"]
};

const BLOCKED_IDENTITY_WORDS = new Set([
  'women', 'minority', 'veteran', 'sdvosb', 'wosb', 'mbe', 'hubzone', 'small', 'business', 'entrepreneur', 'disadvantaged', 'commercial', 'firm', 'company', 'corporation', 'llc'
]);

const AEROSPACE_ENGINEERING_HARDWARE_WORDS = new Set([
  'aerospace', 'propulsion', 'satellite', 'orbital', 'launch', 'telemetry', 'aviation', 'spacecraft', 'space', 'engineering', 'hardware', 'machining', 'fabrication', 'industrial', 'tooling', 'assembly'
]);

function hasWholeWordMatch(text: string, keyword: string): boolean {
  try {
    const regex = new RegExp(`\\b${keyword}\\b`, 'i');
    return regex.test(text);
  } catch {
    return text.toLowerCase().includes(keyword.toLowerCase());
  }
}

const EXCEPTIONS_ENDING_IN_ING = new Set([
  "baking", "catering", "welding", "roofing", "plumbing", "trucking", "shipping", "mining", "farming", "logging", "printing", "packaging", "machining", "engineering"
]);

const BROAD_TECH_METHOD_NOUNS = new Set([
  "computer", "computers", "computing", "software", "hardware", "digital", "online", "web", "website", "app", "apps", "application", "applications", "platform", "platforms", "data", "database", "information", "network", "networks", "model", "models", "modeling", "method", "methods", "methodology", "tool", "tools", "approach", "approaches", "device", "devices", "process", "processes", "analysis", "assessment", "based", "novel", "new", "advanced", "innovative"
]);

const GEOGRAPHIC_AND_LOCATION_TOKENS = new Set([
  // All 50 U.S. state names + DC / PR (including multi-word components)
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware',
  'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky',
  'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi',
  'missouri', 'montana', 'nebraska', 'nevada', 'hampshire', 'jersey', 'mexico', 'york',
  'carolina', 'dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode', 'island',
  'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'wisconsin', 'wyoming',
  'district', 'columbia', 'puerto', 'rico', 'new', 'north', 'south', 'west',
  // U.S. state & territory abbreviations
  'al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'dc', 'fl', 'ga', 'hi', 'id', 'il', 'in', 'ia',
  'ks', 'ky', 'la', 'me', 'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh', 'nj', 'nm',
  'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'pr', 'ri', 'sc', 'sd', 'tn', 'tx', 'ut', 'vt', 'va',
  'wa', 'wv', 'wi', 'wy',
  // Common cities & location descriptors
  'city', 'town', 'county', 'portland', 'seattle', 'austin', 'houston', 'dallas', 'miami',
  'chicago', 'boston', 'atlanta', 'denver', 'phoenix', 'detroit', 'angeles', 'francisco',
  'diego', 'jose', 'antonio', 'philadelphia', 'orleans', 'charlotte', 'raleigh', 'nashville',
  'columbus', 'cleveland', 'cincinnati', 'pittsburgh', 'baltimore', 'richmond', 'sacramento',
  'oakland', 'minneapolis', 'brooklyn', 'manhattan', 'arlington', 'fairfax', 'alexandria',
  'based', 'located', 'headquartered', 'state', 'local', 'regional', 'national', 'american',
  'united', 'states', 'metro', 'metropolitan', 'urban', 'rural', 'area', 'region', 'coast',
  'coastal', 'midwest', 'northeast', 'southeast', 'southwest', 'northwest',
]);

const GENERIC_CROSS_SECTOR_NOUNS = new Set([
  'safety', 'security', 'quality', 'supply', 'chain', 'production', 'control', 'testing',
  'inspection', 'design', 'integration', 'infrastructure', 'logistics', 'distribution',
  'parts', 'components', 'vehicle', 'vehicles',
  'machine', 'machines', 'learning', 'artificial', 'intelligence', 'smart', 'automated', 'automation',
]);

const DYNAMIC_KEYWORD_STRIP_SET = new Set([
  // standard English stopwords
  'and', 'the', 'a', 'an', 'in', 'on', 'for', 'with', 'to', 'of', 'by', 'is', 'are', 'as', 'at', 'from', 'or', 'not', 'this', 'that', 'it', 'its', 'be', 'have', 'has', 'had', 'do', 'does', 'did', 'but', 'they', 'their', 'we', 'our', 'you', 'your', 'he', 'she', 'his', 'her', 'which', 'who', 'whom', 'what', 'where', 'when', 'why', 'how', 'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'too', 'very', 's', 't', 'can', 'will', 'just', 'don', 'should', 'now',
  // demographic & entity terms
  'women', 'woman', 'minority', 'veteran', 'sdvosb', 'hubzone', 'wosb', 'mbe', 'small', 'business', 'businesses', 'company', 'enterprise', 'firm', 'llc', 'inc', 'corp', 'corporation', 'owner', 'owned',
  // universal NAICS structural boilerplate
  'manufacturing', 'manufacturer', 'manufacturers', 'services', 'service', 'retail', 'wholesale', 'trade', 'commercial', 'industrial', 'other', 'all', 'except', 'including', 'miscellaneous', 'related', 'general', 'specialty', 'special', 'custom', 'products', 'product', 'goods', 'materials', 'equipment', 'systems', 'system', 'stores', 'shop', 'studio', 'studios', 'center', 'centers', 'facilities', 'operations', 'activities', 'management', 'consulting', 'support', 'solutions', 'technology', 'technologies', 'research', 'development', 'innovation', 'science', 'scientific', 'training', 'program', 'project'
]);

// Words that appear in almost any business description or notice and say nothing about the sector
const GENERIC_WORDS = new Set([
  'year', 'years', 'annual', 'annually', 'full', 'time', 'last', 'currently', 'based', 'revenue', 'generated', 'brought',
  'employees', 'employ', 'staff', 'have', 'with', 'operate', 'operates', 'structured', 'domestic', 'regional', 'local',
  'developing', 'supplying', 'sourcing', 'agencies', 'agency', 'federal', 'state', 'national', 'public', 'united', 'states',
]);

// A keyword found in more than this share of notices does not tell grants apart
const MAX_NOTICE_SHARE = 0.1;

function isSubstantiveFitKeyword(word: string): boolean {
  const w = word.toLowerCase().trim();
  if (w.length < 4) return false;
  if (w.endsWith('ing') && !EXCEPTIONS_ENDING_IN_ING.has(w)) return false;
  if (GENERIC_WORDS.has(w)) return false;
  if (DYNAMIC_KEYWORD_STRIP_SET.has(w)) return false;
  if (BROAD_TECH_METHOD_NOUNS.has(w)) return false;
  if (GEOGRAPHIC_AND_LOCATION_TOKENS.has(w)) return false;
  if (GENERIC_CROSS_SECTOR_NOUNS.has(w)) return false;
  return true;
}

function noticeText(grant: CachedGrant): string {
  return [grant.title, ...(grant.checklist?.scoring_priorities || []), ...(grant.passages || []).map((p) => p.text)]
    .join(' ')
    .toLowerCase();
}

export function extractProfileKeywords(profile: BusinessProfile, grants: CachedGrant[]): string[] {
  const words = [profile.naicsTitle || '', profile.businessSummary || '']
    .join(' ')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(isSubstantiveFitKeyword);
  const texts = grants.map(noticeText);
  return Array.from(new Set(words)).filter((word) => {
    const regex = new RegExp(`\\b${word}\\b`);
    const hits = texts.filter((t) => regex.test(t)).length;
    return hits > 0 && hits <= texts.length * MAX_NOTICE_SHARE;
  });
}

function extractAssistanceListingInfo(grant: CachedGrant): {
  alnCodes: string[];
  alnTitles: string;
} {
  const listings: unknown[] | undefined = grant.assistance_listings;
  if (!Array.isArray(listings) || listings.length === 0) {
    return { alnCodes: [], alnTitles: '' };
  }
  const codes: string[] = [];
  const titles: string[] = [];
  for (const item of listings) {
    if (typeof item === 'string') {
      const m = item.match(/\b\d{2}\.\d{2,3}\b/);
      if (m) codes.push(m[0]);
      titles.push(item.toLowerCase());
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const rawCode = rec.cfdaNumber ?? rec.cfda_number ?? rec.number ?? rec.aln ?? rec.code;
      if (rawCode != null) codes.push(String(rawCode).trim());
      const rawTitle = rec.programTitle ?? rec.program_title ?? rec.title ?? rec.name;
      if (rawTitle != null) titles.push(String(rawTitle).toLowerCase());
    }
  }
  return { alnCodes: codes, alnTitles: titles.join(' ') };
}

function isDirectPrimarySponsor(
  naicsCode: string,
  sector2: string,
  sector3: string,
  grant: CachedGrant,
  alnCodes: string[],
  agencyText: string
): boolean {
  const hasAlnPrefix = (prefix: string) => alnCodes.some((c) => c.startsWith(`${prefix}.`));
  const opp = (grant.opportunity_number || '').toLowerCase();

  // Aerospace / Defense (3364 / 5417 excluding 541714 / 3327 / 3345 / 5413) <-> NASA (43.xxx) or DOD (12.xxx)
  const isAerospaceDefenseNaics =
    naicsCode.startsWith('3364') ||
    (naicsCode.startsWith('5417') && !naicsCode.startsWith('541714')) ||
    naicsCode.startsWith('3327') ||
    naicsCode.startsWith('3345') ||
    naicsCode.startsWith('5413');
  if (
    isAerospaceDefenseNaics &&
    (hasAlnPrefix('43') ||
      hasAlnPrefix('12') ||
      /\b(nasa|national aeronautics|dod|department of defense|darpa|army|navy|air force|space force|devcom)\b/i.test(agencyText) ||
      /^(nnh|w911|fa\d|hr0011|hq0034)/i.test(opp))
  ) {
    return true;
  }

  // Agriculture / Food (11 / 311 / 312) <-> USDA (10.xxx)
  if (
    (sector2 === '11' || sector3 === '311' || sector3 === '312') &&
    (hasAlnPrefix('10') ||
      /\b(usda|nifa|food & nutrition service|food and nutrition service|agricultural research service)\b/i.test(agencyText) ||
      opp.includes('usda') ||
      opp.includes('nifa'))
  ) {
    return true;
  }

  // Biotech / Healthcare (62 / 3254 / 54171) <-> NIH / HHS (93.xxx)
  if (
    (sector2 === '62' || naicsCode.startsWith('3254') || naicsCode.startsWith('54171')) &&
    (hasAlnPrefix('93') ||
      /\b(nih|national institutes of health|cdc|fda|hhs|health and human services)\b/i.test(agencyText) ||
      /^(pa|par|rfa)-\d{2}-\d+/i.test(opp))
  ) {
    return true;
  }

  // Energy / CleanTech (22 / 335) <-> DOE (81.xxx)
  if (
    (sector2 === '22' || sector3 === '335') &&
    (hasAlnPrefix('81') ||
      /\b(doe|department of energy)\b/i.test(agencyText) ||
      opp.startsWith('de-foa'))
  ) {
    return true;
  }

  // Small Business Growth <-> SBA (59.xxx)
  if (
    naicsCode.length > 0 &&
    (hasAlnPrefix('59') || /\b(sba|small business administration)\b/i.test(agencyText))
  ) {
    return true;
  }

  return false;
}

export function computeApplicantFit(
  keywords: string[],
  grant: CachedGrant,
  profile?: BusinessProfile
): {
  applicantFit: 'Strong Fit' | 'Moderate Fit' | 'Low Fit';
  fitReason: string;
} {
  const titleText = [grant.title || '', grant.displayTitle || ''].join(' ').toLowerCase();
  const agencyText = [grant.agency || '', grant.displayAgency || '', grant.opportunity_number || '']
    .join(' ')
    .toLowerCase();
  const { alnCodes, alnTitles } = extractAssistanceListingInfo(grant);
  const titleAndAln = [titleText, alnTitles].join(' ').trim();
  const hasAlnPrefix = (prefix: string) => alnCodes.some((c) => c.startsWith(`${prefix}.`));
  const opp = (grant.opportunity_number || '').toLowerCase();

  // 1. Bidirectional NAICS-to-Domain Gate
  if (profile) {
    const naicsCode = (profile.naicsCode || '').trim();
    const sector2 = naicsCode.slice(0, 2);
    const sector3 = naicsCode.slice(0, 3);
    const userDesc = [profile.businessSummary || '', profile.naicsTitle || ''].join(' ').toLowerCase();

    // Gate A: Agriculture / Food / Nutrition
    const isAgFoodGrant =
      hasAlnPrefix('10') ||
      /\b(usda|nifa|food & nutrition service|food and nutrition service|agricultural research service|natural resources conservation service|farm service agency)\b/i.test(agencyText) ||
      opp.includes('usda') ||
      opp.includes('nifa') ||
      /\b(food|agriculture|agricultural|crop|crops|livestock|dairy|aquaculture|forestry|nutrition)\b/i.test(titleText);

    if (isAgFoodGrant) {
      const agAllowed =
        sector2 === '11' ||
        sector3 === '311' ||
        sector3 === '312' ||
        sector3 === '722' ||
        /\b(food|foods|agriculture|agricultural|farm|farming|farmer|crop|crops|livestock|dairy|bakery|baking|culinary|restaurant|beverage|nutrition|agribusiness|aquaculture|forestry|grain|pastry|bread)\b/i.test(userDesc);
      if (!agAllowed) {
        return {
          applicantFit: 'Low Fit',
          fitReason: 'Domain mismatch: Agriculture/Food grant requires agriculture, food, or nutrition sector alignment.',
        };
      }
    }

    // Gate B: Biomedical / Clinical Health
    const isBioHealthGrant =
      hasAlnPrefix('93') ||
      /\b(nih|cdc|fda|hhs|national institutes of health|centers for disease control|food and drug administration|health and human services|hrsa|samhsa|ahrq)\b/i.test(agencyText) ||
      /^(pa|par|rfa)-\d{2}-\d+/i.test(opp) ||
      /\b(biomedical|clinical|disease|diseases|patient|patients|medical)\b/i.test(titleAndAln);

    if (isBioHealthGrant) {
      const bioAllowed =
        sector2 === '62' ||
        sector3 === '325' ||
        sector3 === '339' ||
        sector3 === '541' ||
        /\b(medical|biotech|biotechnology|biomedical|clinical|health|healthcare|pharma|pharmaceutical|therapeutic|therapeutics|diagnostic|diagnostics|genomic|genomics|disease|patient|patients|physician|hospital|life sciences)\b/i.test(userDesc);
      if (!bioAllowed) {
        return {
          applicantFit: 'Low Fit',
          fitReason: 'Domain mismatch: Biomedical/Health grant requires healthcare, life sciences, or R&D sector alignment.',
        };
      }
    }

    // Gate C: Aerospace / Space / Defense / Basic STEM
    const isStemDefenseGrant =
      hasAlnPrefix('43') ||
      hasAlnPrefix('12') ||
      hasAlnPrefix('47') ||
      hasAlnPrefix('81') ||
      /\b(nasa|national aeronautics and space|dod|department of defense|darpa|army|navy|air force|space force|defense security|devcom|national science foundation|nsf|department of energy|doe)\b/i.test(agencyText) ||
      /^(nnh|w911|fa\d|hr0011|hq0034|de-foa|nsf-)/i.test(opp);

    if (isStemDefenseGrant) {
      const stemAllowed =
        ['22', '31', '32', '33', '48', '49', '51', '54', '61'].includes(sector2) ||
        /\b(engineering|engineer|scientific|science|aerospace|space|satellite|orbital|propulsion|defense|aviation|robotics|materials|physics|chemistry|software|cybersecurity|computing|energy|solar|battery|hardware|machining|fabrication|manufacturing|technical|r&d|research and development)\b/i.test(userDesc);
      if (!stemAllowed) {
        return {
          applicantFit: 'Low Fit',
          fitReason: 'Domain mismatch: Aerospace/Defense/STEM grant requires manufacturing, STEM, R&D, energy, or education alignment.',
        };
      }
    }

    // Gate D: Arts / Humanities / Culture
    const isArtsGrant =
      hasAlnPrefix('45') ||
      /\b(nea|neh|national endowment for the arts|national endowment for the humanities|institute of museum and library services|imls)\b/i.test(agencyText);

    if (isArtsGrant) {
      const artsAllowed =
        sector2 === '51' ||
        sector2 === '61' ||
        sector2 === '71' ||
        naicsCode === '327110' ||
        /\b(art|arts|artistic|humanities|culture|cultural|museum|library|theater|theatre|music|film|literature|heritage|historic|pottery|ceramics)\b/i.test(userDesc);
      if (!artsAllowed) {
        return {
          applicantFit: 'Low Fit',
          fitReason: 'Domain mismatch: Arts/Humanities grant requires arts, culture, media, or education sector alignment.',
        };
      }
    }
  }

  // 2. Substantive Domain Keyword Matching (with geographic & generic nouns stripped)
  const substantiveKeywords = Array.from(new Set(keywords.map((k) => k.toLowerCase().trim()).filter(isSubstantiveFitKeyword)));
  const prioritiesAndPassages = [
    ...(grant.checklist?.scoring_priorities || []),
    ...(grant.passages || []).map((p) => p.text),
  ]
    .join(' ')
    .toLowerCase();

  const titleMatches = substantiveKeywords.filter((k) => hasWholeWordMatch(titleAndAln, k));
  const priorityMatches = substantiveKeywords.filter((k) => hasWholeWordMatch(prioritiesAndPassages, k));
  const combinedMatches = Array.from(new Set([...titleMatches, ...priorityMatches]));
  const reason = `Notice mentions: ${combinedMatches.join(', ')}`;

  const naicsCode = (profile?.naicsCode || '').trim();
  const sector2 = naicsCode.slice(0, 2);
  const sector3 = naicsCode.slice(0, 3);
  const primarySponsor = profile
    ? isDirectPrimarySponsor(naicsCode, sector2, sector3, grant, alnCodes, agencyText)
    : false;

  // 3. Direct Core-Domain / Agency-Aligned Fit Tiering
  if (titleMatches.length >= 2) {
    return { applicantFit: 'Strong Fit', fitReason: reason };
  }
  if (titleMatches.length >= 1 && (priorityMatches.length >= 2 || primarySponsor)) {
    return { applicantFit: 'Strong Fit', fitReason: reason };
  }
  if (titleMatches.length === 1 || priorityMatches.length >= 2) {
    return { applicantFit: 'Moderate Fit', fitReason: reason };
  }
  return { applicantFit: 'Low Fit', fitReason: 'Too few sector keywords found in this notice' };
}

type SbFocusType = 'SBIR / STTR Set-Aside' | 'Small Business Dedicated' | 'Open to Small Business (Broad)';

function classifySbFocus(grant: CachedGrant): SbFocusType {
  const text = [
    grant.title,
    grant.displayTitle,
    grant.opportunity_number,
    grant.agency,
    ...(grant.checklist?.entity_types || []),
    ...(grant.passages?.map(p => p.text) || [])
  ].join(' ').toLowerCase();

  if (text.includes('sbir') || text.includes('sttr')) {
    return 'SBIR / STTR Set-Aside';
  }
  const entityTypes = (grant.checklist?.entity_types || []).map(e => e.toLowerCase());
  const isDedicated = entityTypes.some(e => e.includes('small business') && entityTypes.length <= 3);
  if (isDedicated || text.includes('small business set-aside') || text.includes('small business dedicated')) {
    return 'Small Business Dedicated';
  }
  return 'Open to Small Business (Broad)';
}

const sbFocusRank: Record<SbFocusType, number> = {
  'SBIR / STTR Set-Aside': 1,
  'Small Business Dedicated': 2,
  'Open to Small Business (Broad)': 3,
};

const fitRank: Record<string, number> = {
  'Strong Fit': 1,
  'Moderate Fit': 2,
  'Low Fit': 3,
};

const tierRank: Record<string, number> = {
  'Likely Eligible': 1,
  'Possibly Eligible': 2,
};

/**
 * Strict, Sequential Two-Stage Matching Pipeline
 */
export function matchGrantsLocally(
  grants: CachedGrant[],
  profile: BusinessProfile,
  sbaStandards: SbaStandardsMap
): MatchGrantsApiResponse {
  const totalCorpus = grants.length;
  const sbaCheck = evaluateSbaSizeStandard(profile, sbaStandards);

  let droppedDeadline = 0;
  let droppedState = 0;
  let droppedEntityOrSize = 0;

  const eligibleItems: Array<{
    grant: CachedGrant;
    eligibilityTier: EligibilityTier;
    entityWarningReason: string | null;
  }> = [];

  // Stage 1 — Hard Eligibility Filter (First Pass on All 709 Grants)
  for (const grant of grants) {
    const evalResult = evaluateEligibility(profile, grant, sbaCheck);
    if (evalResult.eligibilityTier === 'Not Eligible') {
      const reason = evalResult.disqualifyingReason || '';
      if (reason.includes('deadline')) droppedDeadline++;
      else if (reason.includes('Restricted')) droppedState++;
      else droppedEntityOrSize++;
      // Disqualified grants are immediately filtered out and discarded. No applicantFit computed.
    } else {
      eligibleItems.push({
        grant,
        eligibilityTier: evalResult.eligibilityTier,
        entityWarningReason: evalResult.entityWarningReason,
      });
    }
  }

  const eligibleCount = eligibleItems.length;
  const disqualifiedCount = totalCorpus - eligibleCount;

  // Stage 2 — Applicant Fit Scoring (Second Pass on Eligible Grants Only)
  const keywords = extractProfileKeywords(profile, grants);
  const scoredEligible = eligibleItems.map((item) => {
    const grant = item.grant;
    const fitEval = computeApplicantFit(keywords, grant, profile);
    const sbFocus = classifySbFocus(grant);
    const analysis = runSmartLocalFallback(grant, profile);
    const hasOwnerPref = (grant.checklist?.owner_status_preferences || []).length > 0 && profile.ownerStatuses.length > 0;
    const tier: EligibilityTier = hasOwnerPref ? 'Likely Eligible' : item.eligibilityTier;

    return {
      grant,
      fitEval,
      eligibilityTier: tier,
      entityWarningReason: item.entityWarningReason,
      sbFocus,
      analysis,
      hasOwnerPref,
    };
  });

  // Filter out Low Fit grants so they are not shown on the shortlist
  const nonLowFitEligible = scoredEligible.filter(item => item.fitEval.applicantFit !== 'Low Fit');

  // Deterministic Ranking Order:
  // 1. applicantFit rank (Strong Fit = 1, Moderate Fit = 2, Low Fit = 3)
  // 2. eligibilityTier rank (Likely Eligible = 1, Possibly Eligible = 2)
  // 3. sbFocus rank (SBIR / STTR Set-Aside = 1, Small Business Dedicated = 2, Open to Small Business (Broad) = 3)
  // 4. Nearest close_date
  nonLowFitEligible.sort((a, b) => {
    const rankFitA = fitRank[a.fitEval.applicantFit] ?? 3;
    const rankFitB = fitRank[b.fitEval.applicantFit] ?? 3;
    if (rankFitA !== rankFitB) return rankFitA - rankFitB;

    const rankTierA = tierRank[a.eligibilityTier] ?? 2;
    const rankTierB = tierRank[b.eligibilityTier] ?? 2;
    if (rankTierA !== rankTierB) return rankTierA - rankTierB;

    const rankSbA = sbFocusRank[a.sbFocus] ?? 3;
    const rankSbB = sbFocusRank[b.sbFocus] ?? 3;
    if (rankSbA !== rankSbB) return rankSbA - rankSbB;

    const dateA = parseCloseDateMs(a.grant.close_date);
    const dateB = parseCloseDateMs(b.grant.close_date);
    if (dateA !== null && dateB !== null) return dateA - dateB;
    if (dateA !== null) return -1;
    if (dateB !== null) return 1;
    return 0;
  });

  const selectedItems = nonLowFitEligible.slice(0, 10);

  const matches: GrantMatchResult[] = selectedItems.map((item) => {
    const grant = item.grant;
    return {
      grantId: grant.id,
      title: grant.title || grant.displayTitle,
      agency: grant.displayAgency || grant.agency,
      opportunityNumber: grant.opportunity_number,
      awardCeiling: grant.award_ceiling,
      closeDate: grant.close_date,
      url: grant.url,
      eligibilityTier: item.eligibilityTier,
      summaryReason: item.analysis.fitSummary,
      applicantFit: item.fitEval.applicantFit,
      applicantFitReason: item.fitEval.fitReason,
      entityWarningReason: item.entityWarningReason,
      disqualifyingRule: item.fitEval.applicantFit === 'Low Fit' ? item.fitEval.fitReason : null,
      quotedEvidence: item.analysis.quotedEvidence,
      missingInfoQuestions: item.analysis.agencyQuestions,
      matchedPreferences: item.hasOwnerPref ? ['Owner status preference aligned'] : [`NAICS code ${profile.naicsCode} matched`],
      checklist: grant.checklist,
      passages: grant.passages,
    };
  });

  // Show one hard-filtered notice so the owner can see the rule that excluded it.
  // Prefer a sector-relevant one that is still open.
  const excluded = grants
    .map((grant) => ({ grant, result: evaluateEligibility(profile, grant, sbaCheck) }))
    .filter((x) => x.result.eligibilityTier === 'Not Eligible');
  const open = excluded.filter((x) => !(x.result.disqualifyingReason || '').includes('deadline'));
  const example =
    open.find((x) => computeApplicantFit(keywords, x.grant, profile).applicantFit !== 'Low Fit') || open[0] || excluded[0];
  if (example) {
    const { grant, result } = example;
    const analysis = runSmartLocalFallback(grant, profile);
    matches.push({
      grantId: grant.id,
      title: grant.title,
      agency: grant.displayAgency || grant.agency,
      opportunityNumber: grant.opportunity_number,
      awardCeiling: grant.award_ceiling,
      closeDate: grant.close_date,
      url: grant.url,
      eligibilityTier: 'Not Eligible',
      summaryReason: analysis.fitSummary,
      applicantFit: 'Low Fit',
      applicantFitReason: 'Excluded by an eligibility rule',
      entityWarningReason: null,
      disqualifyingRule: result.disqualifyingReason,
      quotedEvidence: [],
      missingInfoQuestions: [],
      matchedPreferences: [],
      checklist: grant.checklist,
      passages: grant.passages,
    });
  }

  return {
    filterStats: {
      totalCorpus,
      eligibleCount,
      disqualifiedCount,
      totalCached: grants.length,
      droppedDeadline,
      droppedState,
      droppedEntityOrSize,
      survivingBeforeCap: eligibleCount,
      sentToAiCount: 0,
      sbaCheck,
    },
    matches,
    cacheStatus: {
      cachedNoticesCount: grants.length,
      totalPassagesCount: grants.reduce((sum, g) => sum + g.passages.length, 0),
      reParsedOnSearch: false,
    },
  };
}
