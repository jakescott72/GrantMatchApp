export type EntityType =
  | ''
  | 'LLC'
  | 'C-Corporation'
  | 'S-Corporation'
  | 'Sole Proprietorship'
  | 'Partnership'
  | '501(c)(3) Nonprofit'
  | 'Cooperative';

export type OwnerStatusId =
  | 'WOSB'
  | 'MBE'
  | 'VOSB'
  | 'SDVOSB'
  | '8(a)'
  | 'HUBZone'
  | 'Rural';

export interface OwnerStatusOption {
  id: OwnerStatusId;
  code: string;
  label: string;
}

export interface NAICSCodeOption {
  code: string;
  title: string;
  keywords: string[];
}

export interface USStateOption {
  code: string;
  name: string;
}

export interface BusinessPreset {
  id: string;
  label: string;
  summary: string;
  description: string;
}

export interface BusinessProfile {
  entityType: EntityType;
  state: string;
  headcount: string;
  annualRevenue: string;
  naicsCode: string;
  naicsTitle: string;
  ownerStatuses: OwnerStatusId[];
  businessSummary?: string;
}

export type ProfileFieldKey = keyof BusinessProfile;

export interface PiiRedactionCounts {
  emails: number;
  phones: number;
  ssns: number;
  eins: number;
}

export interface PiiRedactionResult {
  sanitizedText: string;
  counts: PiiRedactionCounts;
  totalRedacted: number;
}

export interface GrantPassage {
  id: string;
  text: string;
}

export interface GrantChecklist {
  entity_types: string[];
  max_employees: number | null;
  max_revenue_usd: number | null;
  eligible_states: string[];
  naics_codes: string[];
  owner_status_preferences: string[];
  scoring_priorities: string[];
  disqualifiers: string[];
}

export interface GrantApplicantType {
  id: string;
  description: string;
}

export interface CachedGrant {
  id: string;
  title: string;
  displayTitle: string;
  agency: string;
  displayAgency: string;
  opportunity_number: string;
  award_ceiling: number | null;
  close_date: string | null;
  url: string;
  assistance_listings?: Array<Record<string, unknown>>;
  applicant_types: GrantApplicantType[];
  checklist: GrantChecklist;
  passages: GrantPassage[];
  cachedAt?: string;
}

export interface SbaSizeStandard {
  description: string;
  max_employees: number | null;
  max_revenue_usd: number | null;
}

export type SbaStandardsMap = Record<string, SbaSizeStandard>;

export interface SbaCheckSummary {
  qualifiesSmallBusiness: boolean;
  naicsMatched: boolean;
  standardDescription: string;
  thresholdLabel: string;
  exceededReason: string | null;
}

export interface HardFilterStats {
  totalCorpus: number;
  eligibleCount: number;
  disqualifiedCount: number;
  totalCached: number;
  droppedDeadline: number;
  droppedState: number;
  droppedEntityOrSize: number;
  survivingBeforeCap: number;
  sentToAiCount: number;
  sbaCheck: SbaCheckSummary;
}

export type EligibilityTier =
  | 'Likely Eligible'
  | 'Possibly Eligible'
  | 'Not Eligible';

export interface QuotedEvidence {
  passageId: string;
  quote: string;
  relevance: string;
}

export type ApplicantFitLevel = 'Strong Fit' | 'Moderate Fit' | 'Low Fit';

export interface GrantMatchResult {
  grantId: string;
  title: string;
  agency: string;
  opportunityNumber: string;
  awardCeiling: number | null;
  closeDate: string | null;
  url: string;
  eligibilityTier: EligibilityTier;
  summaryReason: string;
  competitiveness?: 'High' | 'Medium' | 'Low';
  applicantFit: ApplicantFitLevel;
  applicantFitReason: string;
  entityWarningReason: string | null;
  disqualifyingRule: string | null;
  quotedEvidence: QuotedEvidence[];
  missingInfoQuestions: string[];
  matchedPreferences: string[];
  checklist: GrantChecklist;
  passages: GrantPassage[];
}

export interface AnalyzeBusinessApiResponse {
  profile: BusinessProfile;
  inferredFields: ProfileFieldKey[];
  redaction: PiiRedactionResult;
}

export interface MatchGrantsApiResponse {
  filterStats: HardFilterStats;
  matches: GrantMatchResult[];
  cacheStatus: {
    cachedNoticesCount: number;
    totalPassagesCount: number;
    reParsedOnSearch: boolean;
  };
}
