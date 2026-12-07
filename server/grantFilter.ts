import type {
  BusinessProfile,
  CachedGrant,
  HardFilterStats,
  SbaCheckSummary,
  SbaStandardsMap,
} from '../src/types/business.ts';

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
      const qualifies =
        headcount === null ? true : headcount <= standard.max_employees;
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
      const qualifies =
        revenue === null ? true : revenue <= standard.max_revenue_usd;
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

  // General SBA fallback when NAICS code is outside the attached 5-code lookup table
  const DEFAULT_MAX_EMPLOYEES = 500;
  const DEFAULT_MAX_REVENUE = 47_000_000;
  const exceedsEmployees =
    headcount !== null && headcount > DEFAULT_MAX_EMPLOYEES;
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


// Grants.gov often lists "Others (see text field...)" or "Unrestricted ... subject to clarification",
// or leaves entity_types empty. In those cases the real applicant rules live in the notice text.
export function needsEntityVerification(grant: CachedGrant): boolean {
  if (grant.checklist.entity_types.length === 0) return true;
  return (grant.applicant_types || []).some((a) =>
    /^others\b|subject to any clarification/i.test(a.description || '')
  );
}

// Detects notices whose own "eligible applicants" passage lists only public bodies
// (states, tribes, municipalities, districts) and never mentions businesses.
export function restrictedToPublicEntities(grant: CachedGrant): boolean {
  const publicTerms =
    /\b((?<!united )states?|tribes?|tribal|municipalit\w*|irrigation district\w*|water district\w*|counties|county|local government\w*|public agenc\w*|state agenc\w*)\b/i;
  const businessTerms =
    /\b(small business\w*|for-?profit\w*|private compan\w*|commercial|corporations?|llc|businesses|industry|private entit\w*)\b/i;

  for (const p of grant.passages || []) {
    const m = p.text.match(
      /(applicants? eligible|eligible (applicants?|entities)|eligible to receive (an award|funding))/i
    );
    if (!m || m.index === undefined) continue;
    let window = p.text.slice(m.index, m.index + 500);
    const cut = window.search(/ineligible/i);
    if (cut > 0) window = window.slice(0, cut);
    if (publicTerms.test(window) && !businessTerms.test(window)) return true;
  }
  return false;
}

function isEntityEligible(
  profile: BusinessProfile,
  grant: CachedGrant,
  qualifiesSmallBusiness: boolean
): boolean {
  const allowed = grant.checklist.entity_types.map((e) => e.toLowerCase());

  // No structured applicant types: read the notice text. If it limits applicants to public bodies
  // (e.g. Reclamation WaterSMART / Title XVI), a business cannot apply.
  if (allowed.length === 0) {
    return !(
      profile.entityType !== '501(c)(3) Nonprofit' && restrictedToPublicEntities(grant)
    );
  }

  // Informational notices are not funding opportunities
  if (allowed.every((e) => e.includes('informational notice'))) {
    return false;
  }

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

  // Commercial / small business entity types (LLC, C-Corp, S-Corp, Sole Prop, Partnership, Cooperative)
  if (!qualifiesSmallBusiness) {
    // Business exceeds SBA small-business size standard: drop grants restricted to small businesses only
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

function matchesOwnerPreferences(
  profile: BusinessProfile,
  grant: CachedGrant
): boolean {
  const prefs = grant.checklist.owner_status_preferences.map((p) =>
    p.toLowerCase()
  );
  if (prefs.length === 0 || profile.ownerStatuses.length === 0) return false;

  return profile.ownerStatuses.some((status) => {
    const s = status.toLowerCase();
    if (s === 'vosb' || s === 'sdvosb') {
      return prefs.some((p) => p.includes('veteran') || p.includes('vosb'));
    }
    return prefs.some((p) => p.includes(s));
  });
}

export interface DeterministicFilterResult {
  survivingGrants: CachedGrant[];
  excludedGrants: { grant: CachedGrant; reason: string }[];
  stats: HardFilterStats;
}

export function filterGrantsForProfile(
  grants: CachedGrant[],
  profile: BusinessProfile,
  sbaStandards: SbaStandardsMap,
  maxSurviving = 18
): DeterministicFilterResult {
  const nowMs = Date.now();
  const sbaCheck = evaluateSbaSizeStandard(profile, sbaStandards);
  const headcount = parseHeadcountNumber(profile.headcount);
  const revenue = parseCurrencyNumber(profile.annualRevenue);

  let droppedDeadline = 0;
  let droppedState = 0;
  let droppedEntityOrSize = 0;

  const passed: CachedGrant[] = [];
  const excludedGrants: { grant: CachedGrant; reason: string }[] = [];

  for (const grant of grants) {
    // 1. Drop passed deadlines
    const closeMs = parseCloseDateMs(grant.close_date);
    if (closeMs !== null && closeMs < nowMs) {
      droppedDeadline += 1;
      excludedGrants.push({
        grant,
        reason: `Application deadline passed on ${grant.close_date}.`,
      });
      continue;
    }

    // 2. Drop ineligible states / foreign-only jurisdictions
    if (!isStateEligible(profile.state, grant)) {
      droppedState += 1;
      excludedGrants.push({
        grant,
        reason: `Restricted to ${grant.checklist.eligible_states.join(', ')}; applicant operates in ${profile.state || 'the United States'}.`,
      });
      continue;
    }

    // 3. Drop restricted entity types & SBA/grant size limits
    if (!isEntityEligible(profile, grant, sbaCheck.qualifiesSmallBusiness)) {
      droppedEntityOrSize += 1;
      excludedGrants.push({
        grant,
        reason: !sbaCheck.qualifiesSmallBusiness
          ? sbaCheck.exceededReason || 'Exceeds SBA small business size standard.'
          : grant.checklist.entity_types.length === 0
            ? `Notice text limits eligible applicants to public bodies (states, tribes, municipalities); "${profile.entityType}" is not listed.`
            : `Entity type "${profile.entityType}" is not in eligible applicant list (${grant.checklist.entity_types.slice(0, 4).join(', ')}).`,
      });
      continue;
    }

    // Check explicit grant-level employee/revenue caps if present
    if (
      grant.checklist.max_employees !== null &&
      headcount !== null &&
      headcount > grant.checklist.max_employees
    ) {
      droppedEntityOrSize += 1;
      excludedGrants.push({
        grant,
        reason: `Exceeds notice cap of ${grant.checklist.max_employees} employees.`,
      });
      continue;
    }

    if (
      grant.checklist.max_revenue_usd !== null &&
      revenue !== null &&
      revenue > grant.checklist.max_revenue_usd
    ) {
      droppedEntityOrSize += 1;
      excludedGrants.push({
        grant,
        reason: `Exceeds notice revenue cap of $${grant.checklist.max_revenue_usd.toLocaleString('en-US')}.`,
      });
      continue;
    }

    // Drop historic FY 2012 no-deadline solicitation if open opportunities exist
    if (grant.close_date === null && /FY\s*201\d/i.test(grant.displayTitle)) {
      droppedDeadline += 1;
      excludedGrants.push({
        grant,
        reason: 'Historical solicitation cycle (FY 2012) is no longer active.',
      });
      continue;
    }

    passed.push(grant);
  }

  // Sort by nearest upcoming deadline (dated notices ascending, rolling notices after)
  const sortByDeadline = (a: CachedGrant, b: CachedGrant) => {
    const da = parseCloseDateMs(a.close_date) ?? Number.MAX_SAFE_INTEGER;
    const db = parseCloseDateMs(b.close_date) ?? Number.MAX_SAFE_INTEGER;
    return da - db;
  };

  passed.sort(sortByDeadline);

  // Preserve any owner-status-preferred surviving grants (e.g. DEVCOM BAA with WOSB/MBE/Veteran/HUBZone)
  // alongside nearest-deadline surviving grants, capped to maxSurviving (~18) and sorted by nearest deadline
  const priorityMatches = passed.filter((g) => matchesOwnerPreferences(profile, g));
  const selectedIds = new Set(priorityMatches.map((g) => g.id));
  const selected: CachedGrant[] = [...priorityMatches];

  for (const grant of passed) {
    if (selected.length >= maxSurviving) break;
    if (!selectedIds.has(grant.id)) {
      selected.push(grant);
      selectedIds.add(grant.id);
    }
  }

  selected.sort(sortByDeadline);

  const totalCorpus = grants.length;
  const eligibleCount = passed.length;
  const disqualifiedCount = totalCorpus - eligibleCount;

  return {
    survivingGrants: selected,
    excludedGrants,
    stats: {
      totalCorpus,
      eligibleCount,
      disqualifiedCount,
      totalCached: grants.length,
      droppedDeadline,
      droppedState,
      droppedEntityOrSize,
      survivingBeforeCap: passed.length,
      sentToAiCount: selected.length,
      sbaCheck,
    },
  };
}
