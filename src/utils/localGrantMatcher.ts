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
  "baking", "catering", "welding", "roofing", "plumbing", "trucking", "shipping", "mining", "farming", "logging", "printing", "packaging", "machining"
]);

const BROAD_TECH_METHOD_NOUNS = new Set([
  "computer", "computers", "computing", "software", "hardware", "digital", "online", "web", "website", "app", "apps", "application", "applications", "platform", "platforms", "data", "database", "information", "network", "networks", "model", "models", "modeling", "method", "methods", "methodology", "tool", "tools", "approach", "approaches", "device", "devices", "process", "processes", "analysis", "assessment", "based", "novel", "new", "advanced", "innovative"
]);

const DYNAMIC_KEYWORD_STRIP_SET = new Set([
  // standard English stopwords
  'and', 'the', 'a', 'an', 'in', 'on', 'for', 'with', 'to', 'of', 'by', 'is', 'are', 'as', 'at', 'from', 'or', 'not', 'this', 'that', 'it', 'its', 'be', 'have', 'has', 'had', 'do', 'does', 'did', 'but', 'they', 'their', 'we', 'our', 'you', 'your', 'he', 'she', 'his', 'her', 'which', 'who', 'whom', 'what', 'where', 'when', 'why', 'how', 'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'too', 'very', 's', 't', 'can', 'will', 'just', 'don', 'should', 'now',
  // demographic & entity terms
  'women', 'woman', 'minority', 'veteran', 'sdvosb', 'hubzone', 'wosb', 'mbe', 'small', 'business', 'businesses', 'company', 'enterprise', 'firm', 'llc', 'inc', 'corp', 'corporation', 'owner', 'owned',
  // universal NAICS structural boilerplate
  'manufacturing', 'manufacturer', 'manufacturers', 'services', 'service', 'retail', 'wholesale', 'trade', 'commercial', 'industrial', 'other', 'all', 'except', 'including', 'miscellaneous', 'related', 'general', 'specialty', 'special', 'custom', 'products', 'product', 'goods', 'materials', 'equipment', 'machinery', 'systems', 'system', 'stores', 'shop', 'studio', 'studios', 'center', 'centers', 'facilities', 'operations', 'activities', 'management', 'consulting', 'support', 'solutions', 'technology', 'technologies', 'research', 'development', 'innovation', 'science', 'scientific', 'training', 'program', 'project'
]);

export function computeApplicantFit(profile: BusinessProfile, grant: CachedGrant): {
  applicantFit: 'Strong Fit' | 'Moderate Fit' | 'Low Fit';
  fitReason: string;
} {
  const naicsCode = profile.naicsCode || '';
  const sector2 = naicsCode.slice(0, 2);
  const profileDesc = [
    profile.naicsTitle || '',
    profile.businessSummary || ''
  ].join(' ').toLowerCase();

  const agencyAndAlnText = [
    grant.agency || '',
    grant.displayAgency || '',
    grant.opportunity_number || '',
    grant.title || '',
    grant.displayTitle || '',
    Array.isArray((grant as any).assistance_listings) ? (grant as any).assistance_listings.join(' ') : '',
    (grant as any).assistance_listing_title || '',
    ...(grant.passages?.map(p => p.text) || [])
  ].join(' ').toLowerCase();

  // 1. Universal 2-Digit NAICS → Federal Agency / Assistance Listing (ALN) Domain Gate
  // 93.xxx / NIH / CDC / FDA / HHS ("Biomedical", "Health", "Clinical")
  const isHHS = agencyAndAlnText.includes('93.') || agencyAndAlnText.includes('nih') || agencyAndAlnText.includes('national institutes of health') || agencyAndAlnText.includes('cdc') || agencyAndAlnText.includes('centers for disease control') || agencyAndAlnText.includes('fda') || agencyAndAlnText.includes('food and drug administration') || agencyAndAlnText.includes('hhs') || agencyAndAlnText.includes('health and human services') || agencyAndAlnText.includes('biomedical') || agencyAndAlnText.includes('clinical') || agencyAndAlnText.includes('health');
  if (isHHS) {
    const hasBiomedNAICS = sector2 === '62' || naicsCode.startsWith('3254') || naicsCode.startsWith('3391') || naicsCode.startsWith('54171');
    const hasHealthTerms = profileDesc.includes('health') || profileDesc.includes('medical') || profileDesc.includes('biomedical') || profileDesc.includes('biotech') || profileDesc.includes('clinical') || profileDesc.includes('therapeutic') || profileDesc.includes('pharma') || profileDesc.includes('diagnostic') || profileDesc.includes('genomic') || profileDesc.includes('hospital') || profileDesc.includes('physician');
    if (!hasBiomedNAICS && !hasHealthTerms) {
      return {
        applicantFit: 'Low Fit',
        fitReason: 'Agency requires biomedical, health, or clinical NAICS sector or health capabilities'
      };
    }
  }

  // 12.xxx / DOD / Army / Navy / Air Force / DARPA
  const isDOD = agencyAndAlnText.includes('12.') || agencyAndAlnText.includes('dod') || agencyAndAlnText.includes('department of defense') || agencyAndAlnText.includes('army') || agencyAndAlnText.includes('navy') || agencyAndAlnText.includes('air force') || agencyAndAlnText.includes('darpa') || agencyAndAlnText.includes('defense');
  if (isDOD) {
    const hasDefenseNAICS = ['23', '31', '32', '33', '48', '49', '51', '54'].includes(sector2);
    const hasDefenseTerms = profileDesc.includes('defense') || profileDesc.includes('military') || profileDesc.includes('engineering') || profileDesc.includes('aerospace') || profileDesc.includes('machining') || profileDesc.includes('hardware') || profileDesc.includes('logistics') || profileDesc.includes('tech') || profileDesc.includes('cyber') || profileDesc.includes('software') || profileDesc.includes('manufacturing') || profileDesc.includes('construction');
    if (!hasDefenseNAICS && !hasDefenseTerms) {
      return {
        applicantFit: 'Low Fit',
        fitReason: 'Agency requires manufacturing, tech, R&D, construction, logistics NAICS or defense/engineering capabilities'
      };
    }
  }

  // 47.xxx / NSF, 43.xxx / NASA, 81.xxx / DOE
  const isNSFNASADOE = agencyAndAlnText.includes('47.') || agencyAndAlnText.includes('nsf') || agencyAndAlnText.includes('national science foundation') || agencyAndAlnText.includes('43.') || agencyAndAlnText.includes('nasa') || agencyAndAlnText.includes('national aeronautics') || agencyAndAlnText.includes('81.') || agencyAndAlnText.includes('department of energy') || agencyAndAlnText.includes('doe');
  if (isNSFNASADOE) {
    const hasStemNAICS = ['22', '31', '32', '33', '51', '54', '61'].includes(sector2);
    const hasStemTerms = profileDesc.includes('research') || profileDesc.includes('science') || profileDesc.includes('scientific') || profileDesc.includes('r&d') || profileDesc.includes('energy') || profileDesc.includes('solar') || profileDesc.includes('physics') || profileDesc.includes('chemistry') || profileDesc.includes('biology') || profileDesc.includes('engineering') || profileDesc.includes('tech') || profileDesc.includes('education') || profileDesc.includes('stem') || profileDesc.includes('manufacturing');
    if (!hasStemNAICS && !hasStemTerms) {
      return {
        applicantFit: 'Low Fit',
        fitReason: 'Agency requires STEM, R&D, tech, manufacturing, energy, or education NAICS or scientific R&D capabilities'
      };
    }
  }

  // 10.xxx / USDA
  const isUSDA = agencyAndAlnText.includes('10.') || agencyAndAlnText.includes('usda') || agencyAndAlnText.includes('department of agriculture') || agencyAndAlnText.includes('agricultural');
  if (isUSDA) {
    const hasAgNAICS = sector2 === '11' || naicsCode.startsWith('311') || naicsCode.startsWith('312') || sector2 === '722';
    const hasAgTerms = profile.ownerStatuses.includes('Rural') || profileDesc.includes('rural') || profileDesc.includes('farm') || profileDesc.includes('agricultur') || profileDesc.includes('food') || profileDesc.includes('crop') || profileDesc.includes('forestry') || profileDesc.includes('bakery') || profileDesc.includes('baking') || profileDesc.includes('restaurant') || profileDesc.includes('bev');
    if (!hasAgNAICS && !hasAgTerms) {
      return {
        applicantFit: 'Low Fit',
        fitReason: 'USDA grants require agriculture, food, forestry, or rural sector/focus'
      };
    }
  }

  // 45.xxx / NEA / NEH
  const isNEANEH = agencyAndAlnText.includes('45.') || agencyAndAlnText.includes('nea') || agencyAndAlnText.includes('neh') || agencyAndAlnText.includes('national endowment for the arts') || agencyAndAlnText.includes('national endowment for the humanities');
  if (isNEANEH) {
    const hasArtsNAICS = ['51', '61', '71'].includes(sector2) || naicsCode.startsWith('327110');
    const hasArtsTerms = profileDesc.includes('art') || profileDesc.includes('culture') || profileDesc.includes('humanities') || profileDesc.includes('media') || profileDesc.includes('craft') || profileDesc.includes('design') || profileDesc.includes('museum') || profileDesc.includes('theater') || profileDesc.includes('music') || profileDesc.includes('literary');
    if (!hasArtsNAICS && !hasArtsTerms) {
      return {
        applicantFit: 'Low Fit',
        fitReason: 'NEA/NEH grants require arts, culture, media, humanities, or craft sector or cultural focus'
      };
    }
  }

  // 2. Sector-Agnostic Dynamic Keyword Extraction with -ing & Tech Noun Filters
  const rawTokens = profileDesc.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/);
  const candidateKeywords: string[] = [];
  for (const token of rawTokens) {
    const clean = token.trim();
    if (clean.length >= 4 && !DYNAMIC_KEYWORD_STRIP_SET.has(clean)) {
      if (BROAD_TECH_METHOD_NOUNS.has(clean)) {
        continue;
      }
      if (clean.endsWith('ing') && !EXCEPTIONS_ENDING_IN_ING.has(clean)) {
        continue;
      }
      candidateKeywords.push(clean);
    }
  }
  const uniqueKeywords = Array.from(new Set(candidateKeywords));

  const titleAndAlnText = [
    grant.title || '',
    grant.displayTitle || '',
    (grant as any).assistance_listing_title || '',
    Array.isArray((grant as any).assistance_listings) ? (grant as any).assistance_listings.join(' ') : ''
  ].join(' ').toLowerCase();

  const titleMatches: string[] = [];
  for (const kw of uniqueKeywords) {
    if (hasWholeWordMatch(titleAndAlnText, kw)) {
      titleMatches.push(kw);
    }
  }

  const prioritiesText = (grant.checklist?.scoring_priorities || []).join(' ').toLowerCase();
  const priorityMatches: string[] = [];
  for (const kw of uniqueKeywords) {
    if (hasWholeWordMatch(prioritiesText, kw)) {
      priorityMatches.push(kw);
    }
  }

  const allMatchedWords = Array.from(new Set([...titleMatches, ...priorityMatches]));
  const reason = allMatchedWords.length > 0 ? `Title: ${allMatchedWords.join(', ')}` : 'Agency domain gate passed';

  // 3. Multi-Keyword Corroboration Thresholds
  let applicantFit: 'Strong Fit' | 'Moderate Fit' | 'Low Fit' = 'Low Fit';

  if (titleMatches.length >= 2 || (titleMatches.length >= 1 && priorityMatches.length >= 2)) {
    applicantFit = 'Strong Fit';
  } else if ((titleMatches.length === 1 && priorityMatches.length < 2) || (titleMatches.length === 0 && priorityMatches.length >= 3)) {
    applicantFit = 'Moderate Fit';
  } else {
    applicantFit = 'Low Fit';
  }

  if (applicantFit === 'Low Fit') {
    return {
      applicantFit: 'Low Fit',
      fitReason: 'Insufficient distinct keyword corroboration in title or scoring priorities'
    };
  }

  return {
    applicantFit,
    fitReason: reason
  };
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
  const scoredEligible = eligibleItems.map((item) => {
    const grant = item.grant;
    const fitEval = computeApplicantFit(profile, grant);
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
      agency: grant.displayAgency,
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
      sentToAiCount: matches.length,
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
