import { NAICS_CATALOG, US_STATES } from '../data/presets';
import type {
  BusinessProfile,
  EntityType,
  OwnerStatusId,
  ProfileFieldKey,
} from '../types/business';

export interface ParseResult {
  profile: BusinessProfile;
  inferredFields: ProfileFieldKey[];
}

export const EMPTY_PROFILE: BusinessProfile = {
  entityType: '',
  state: '',
  headcount: '',
  annualRevenue: '',
  naicsCode: '',
  naicsTitle: '',
  ownerStatuses: [],
};

function parseEntityType(text: string): EntityType {
  const lower = text.toLowerCase();
  if (/\b(501\s*\(?c\)?\s*\(?3\)?|non[\s-]?profit|not[\s-]?for[\s-]?profit)\b/.test(lower)) {
    return '501(c)(3) Nonprofit';
  }
  if (/\b(c[\s-]?corp(?:oration)?)\b/.test(lower)) {
    return 'C-Corporation';
  }
  if (/\b(s[\s-]?corp(?:oration)?)\b/.test(lower)) {
    return 'S-Corporation';
  }
  if (/\b(l\.?l\.?c\.?|limited liability company)\b/.test(lower)) {
    return 'LLC';
  }
  if (/\b(sole proprietor(?:ship)?|dba|doing business as)\b/.test(lower)) {
    return 'Sole Proprietorship';
  }
  if (/\b(partnership|llp|limited liability partnership)\b/.test(lower)) {
    return 'Partnership';
  }
  if (/\b(co-?op|cooperative)\b/.test(lower)) {
    return 'Cooperative';
  }
  if (/\b(inc\.?|incorporated|corporation)\b/.test(lower)) {
    return 'C-Corporation';
  }
  return '';
}

function parseState(text: string): string {
  const lower = text.toLowerCase();

  // Check Washington, DC before Washington state to avoid false positive on "Washington"
  if (/\b(washington,?\s*d\.?c\.?|district of columbia|d\.c\.)\b/i.test(text)) {
    return 'DC';
  }

  // Match full state names (longest first to handle West Virginia before Virginia, etc.)
  const sortedByName = [...US_STATES].sort((a, b) => b.name.length - a.name.length);
  for (const st of sortedByName) {
    const escaped = st.name.toLowerCase().replace(/\s+/g, '\\s+');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(lower)) {
      return st.code;
    }
  }

  // Match explicit uppercase 2-letter postal abbreviations in geographical contexts
  const postalContext = text.match(
    /(?:,\s*|\bin\s+|\bfrom\s+|\bstate of\s+)([A-Z]{2})\b/
  );
  if (postalContext) {
    const candidate = postalContext[1];
    if (US_STATES.some((s) => s.code === candidate)) {
      return candidate;
    }
  }

  return '';
}

function parseHeadcount(text: string): string {
  const lower = text.toLowerCase();

  if (/\b(solo founder|solopreneur|just me|one-person|1-person)\b/.test(lower)) {
    return '1';
  }

  const patterns = [
    /\b(\d{1,4})\s*(?:full[\s-]?time|part[\s-]?time|fte)?\s*(?:employees|employee|staff|workers|people|team members|machinists|engineers|technicians|bakers|developers)\b/i,
    /\b(?:employ|employing|have|with|team of|headcount of|staff of)\s+(?:about\s+|around\s+|roughly\s+)?(\d{1,4})\b/i,
    /\b(\d{1,4})[\s-]person\b/i,
  ];

  for (const regex of patterns) {
    const match = text.match(regex);
    if (match && match[1]) {
      const count = parseInt(match[1], 10);
      if (!Number.isNaN(count) && count >= 0 && count <= 10000) {
        return String(count);
      }
    }
  }

  return '';
}

export function formatCurrencyInput(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10);
  if (Number.isNaN(num)) return '';
  return `$${num.toLocaleString('en-US')}`;
}

function parseAnnualRevenue(text: string): string {
  const lower = text.toLowerCase();

  if (/\b(pre[\s-]?revenue|no revenue|zero revenue|\$0\b)\b/.test(lower)) {
    return '$0';
  }

  // Match dollar amounts with optional M/million/K/thousand suffixes
  const dollarMatch = text.match(
    /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(million|mil|m|thousand|k)?\b/i
  );
  if (dollarMatch) {
    const numeric = parseFloat(dollarMatch[1].replace(/,/g, ''));
    const unit = (dollarMatch[2] || '').toLowerCase();
    if (!Number.isNaN(numeric)) {
      let amount = numeric;
      if (unit === 'm' || unit === 'mil' || unit === 'million') {
        amount = numeric * 1_000_000;
      } else if (unit === 'k' || unit === 'thousand') {
        amount = numeric * 1_000;
      }
      return `$${Math.round(amount).toLocaleString('en-US')}`;
    }
  }

  // Match revenue phrases without a leading dollar sign (e.g. "revenue of 600k")
  const contextualMatch = text.match(
    /\b(?:revenue|sales|turnover)\s+(?:of|around|about|roughly)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(million|mil|m|thousand|k)\b/i
  );
  if (contextualMatch) {
    const numeric = parseFloat(contextualMatch[1].replace(/,/g, ''));
    const unit = contextualMatch[2].toLowerCase();
    if (!Number.isNaN(numeric)) {
      const multiplier =
        unit === 'm' || unit === 'mil' || unit === 'million' ? 1_000_000 : 1_000;
      return `$${Math.round(numeric * multiplier).toLocaleString('en-US')}`;
    }
  }

  return '';
}

function parseNAICS(text: string): { code: string; title: string } {
  // Check for an explicit 6-digit NAICS code in the prompt
  const explicit = text.match(/\bnaics(?:\s+code)?[\s:#-]*(\d{6})\b/i);
  if (explicit) {
    const code = explicit[1];
    const match = NAICS_CATALOG.find((item) => item.code === code);
    return {
      code,
      title: match ? match.title : '',
    };
  }

  const lower = text.toLowerCase();
  let bestScore = 0;
  let bestMatch: { code: string; title: string } | null = null;

  for (const entry of NAICS_CATALOG) {
    let score = 0;
    for (const kw of entry.keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'i');
      if (regex.test(lower)) {
        // Multi-word phrases carry higher specificity
        score += kw.includes(' ') ? 3 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestMatch = { code: entry.code, title: entry.title };
    }
  }

  return bestMatch ?? { code: '', title: '' };
}

function parseOwnerStatuses(text: string): OwnerStatusId[] {
  const lower = text.toLowerCase();
  const statuses: OwnerStatusId[] = [];

  if (/\b(wosb|edwosb|wbe|wom[ae]n[\s-]?owned|female[\s-]?(?:owned|founded|led))\b/.test(lower)) {
    statuses.push('WOSB');
  }
  if (
    /\b(mbe|minority[\s-]?owned|black[\s-]?owned|hispanic[\s-]?owned|latino[\s-]?owned|asian[\s-]?owned|indigenous[\s-]?owned|native american[\s-]?owned)\b/.test(
      lower
    )
  ) {
    statuses.push('MBE');
  }
  if (/\b(sdvosb|service[\s-]?disabled\s+veteran)\b/.test(lower)) {
    statuses.push('SDVOSB');
    statuses.push('VOSB');
  } else if (/\b(vosb|veteran[\s-]?owned|military veteran)\b/.test(lower)) {
    statuses.push('VOSB');
  }
  if (/\b(8\s*\(?a\)?|socially and economically disadvantaged)\b/.test(lower)) {
    statuses.push('8(a)');
  }
  if (/\b(hubzone|historically underutilized)\b/.test(lower)) {
    statuses.push('HUBZone');
  }
  if (/\b(rural|usda|agricultural community)\b/.test(lower)) {
    statuses.push('Rural');
  }

  return Array.from(new Set(statuses));
}

export function analyzeBusinessDescription(description: string): ParseResult {
  const trimmed = description.trim();
  if (!trimmed) {
    return {
      profile: { ...EMPTY_PROFILE, ownerStatuses: [] },
      inferredFields: [],
    };
  }

  const entityType = parseEntityType(trimmed);
  const state = parseState(trimmed);
  const headcount = parseHeadcount(trimmed);
  const annualRevenue = parseAnnualRevenue(trimmed);
  const naics = parseNAICS(trimmed);
  const ownerStatuses = parseOwnerStatuses(trimmed);

  const inferredFields: ProfileFieldKey[] = [];
  if (entityType) inferredFields.push('entityType');
  if (state) inferredFields.push('state');
  if (headcount) inferredFields.push('headcount');
  if (annualRevenue) inferredFields.push('annualRevenue');
  if (naics.code) inferredFields.push('naicsCode');
  if (naics.title) inferredFields.push('naicsTitle');
  if (ownerStatuses.length > 0) inferredFields.push('ownerStatuses');

  return {
    profile: {
      entityType,
      state,
      headcount,
      annualRevenue,
      naicsCode: naics.code,
      naicsTitle: naics.title,
      ownerStatuses,
    },
    inferredFields,
  };
}
