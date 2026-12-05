import type { BusinessProfile, CachedGrant, QuotedEvidence } from '../types/business';

export type EngineStatus = 'checking' | 'ready' | 'downloading' | 'fallback';

let baseSession: any = null;
let engineStatus: EngineStatus = 'checking';
let availabilityCache: string | null = null;

export async function checkLanguageModelAvailability(): Promise<string> {
  if (availabilityCache) return availabilityCache;
  try {
    if (typeof window !== 'undefined') {
      if ((window as any).LanguageModel?.availability) {
        const res = await (window as any).LanguageModel.availability();
        availabilityCache = res;
        return res;
      }
      if ((window as any).ai?.languageModel?.capabilities) {
        const caps = await (window as any).ai.languageModel.capabilities();
        availabilityCache = caps.available;
        return caps.available;
      }
    }
  } catch (err) {
    console.warn('LanguageModel availability check error:', err);
  }
  availabilityCache = 'no';
  return 'no';
}

export async function prewarmBaseSession(businessDescription: string): Promise<any> {
  if (!businessDescription || businessDescription.trim().length < 4) {
    return null;
  }
  const avail = await checkLanguageModelAvailability();
  if (avail === 'no' || avail === 'unavailable' || avail === 'readily-not') {
    engineStatus = 'fallback';
    return null;
  }

  if (baseSession) {
    return baseSession;
  }

  try {
    engineStatus = avail === 'after-download' || avail === 'downloading' ? 'downloading' : 'ready';
    const systemPrompt = `You are an expert federal grant analyst and strategic fit evaluator for small businesses and innovators. Your task is to evaluate strategic alignment, competitiveness, extract verbatim quote evidence from grant passages, and generate specific high-value program officer questions grounded in the notice text.`;

    if ((window as any).LanguageModel?.create) {
      baseSession = await (window as any).LanguageModel.create({ systemPrompt });
    } else if ((window as any).ai?.languageModel?.create) {
      baseSession = await (window as any).ai.languageModel.create({ systemPrompt });
    }

    engineStatus = baseSession ? 'ready' : 'fallback';
    return baseSession;
  } catch (err) {
    console.warn('Failed to pre-warm LanguageModel session:', err);
    engineStatus = 'fallback';
    return null;
  }
}

export function getCurrentEngineStatus(): EngineStatus {
  return engineStatus;
}

function selectTopPassages(passages: { id: string; text: string }[], profile: BusinessProfile) {
  if (!passages || passages.length === 0) return [];
  const terms = [
    profile.naicsTitle?.toLowerCase() || '',
    profile.entityType?.toLowerCase() || '',
    ...(profile.businessSummary?.toLowerCase().split(/\s+/) || [])
  ].filter(t => t.length > 3);

  const scored = passages.map(p => {
    const textLower = p.text.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (textLower.includes(term)) score += 1;
    }
    return { p, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 4).map(s => s.p);
}

function getDefaultEvidence(grant: CachedGrant): QuotedEvidence[] {
  const grounded: QuotedEvidence[] = [];
  if (grant.passages && grant.passages.length > 0) {
    const p1 = grant.passages[0];
    grounded.push({
      passageId: p1.id,
      quote: p1.text.slice(0, 220) + (p1.text.length > 220 ? '...' : ''),
      relevance: 'Primary notice scope and eligibility criteria.'
    });
    if (grant.passages.length > 1) {
      const p2 = grant.passages[1];
      grounded.push({
        passageId: p2.id,
        quote: p2.text.slice(0, 220) + (p2.text.length > 220 ? '...' : ''),
        relevance: 'Secondary evaluation priority and funding allocation.'
      });
    }
  }
  return grounded;
}

function getDefaultQuestions(grant: CachedGrant): string[] {
  const questions: string[] = [];
  const combinedText = [
    ...(grant.checklist?.scoring_priorities || []),
    ...(grant.checklist?.disqualifiers || []),
    ...(grant.passages?.map(p => p.text) || [])
  ].join(' ').toLowerCase();

  if (combinedText.includes('match') || combinedText.includes('cost share') || combinedText.includes('cost-sharing') || combinedText.includes('matching funds')) {
    questions.push('What are the specific matching-fund or cost-share percentage requirements, and are in-kind contributions fully allowable?');
  }
  
  if (combinedText.includes('indirect cost') || combinedText.includes('overhead') || combinedText.includes('indirect rate') || combinedText.includes('cap')) {
    questions.push('What indirect cost rate limitations or overhead caps does the program enforce on commercial recipients?');
  }

  if (combinedText.includes('rolling') || combinedText.includes('cycle') || combinedText.includes('deadline')) {
    questions.push('Is this application reviewed on a rolling basis or evaluated in distinct submission cycles with fixed cutoffs?');
  }

  if (combinedText.includes('subaward') || combinedText.includes('subcontract') || combinedText.includes('sub-recipient')) {
    questions.push('What are the compliance and pass-through requirements for partnering with academic or commercial subrecipients?');
  }

  if (combinedText.includes('wosb') || combinedText.includes('mbe') || combinedText.includes('sdvosb') || combinedText.includes('hubzone') || combinedText.includes('preference')) {
    questions.push('What scoring weight or preference is assigned to socio-economic certifications (e.g., WOSB/MBE/SDVOSB) during peer review?');
  }

  if (questions.length < 3) {
    if (combinedText.includes('equipment') || combinedText.includes('rd') || combinedText.includes('research')) {
      questions.push('How does the agency evaluate allowable capital equipment expenses versus direct R&D labor costs in Year 1?');
    } else {
      questions.push('What is the expected timeline for initial review feedback and final funding obligation post-submission?');
    }
  }

  return questions.slice(0, 3);
}

export function runSmartLocalFallback(grant: CachedGrant, profile: BusinessProfile): {
  fitSummary: string;
  tier: 'Likely Eligible' | 'Possibly Eligible';
  competitiveness: 'High' | 'Medium' | 'Low';
  quotedEvidence: QuotedEvidence[];
  agencyQuestions: string[];
} {
  const topPassages = selectTopPassages(grant.passages, profile);
  const combinedText = [
    ...(grant.checklist?.scoring_priorities || []),
    ...(grant.checklist?.disqualifiers || []),
    ...(topPassages.map(p => p.text))
  ].join(' ').toLowerCase();

  const sector = profile.naicsTitle || profile.entityType || 'commercial innovation';
  const agency = grant.displayAgency || grant.agency || 'Federal Agency';

  let highlightDetail = '';
  if (combinedText.includes('cost-sharing') || combinedText.includes('matching') || combinedText.includes('cost share')) {
    highlightDetail = ' Notice evaluation highlights structured cost-sharing guidelines aligning with your capital structure.';
  } else if (combinedText.includes('indirect cost') || combinedText.includes('overhead')) {
    highlightDetail = ' Program guidelines outline clear indirect cost caps applicable to commercial entities.';
  } else if (combinedText.includes('wosb') || combinedText.includes('mbe') || combinedText.includes('preference')) {
    highlightDetail = ' Review criteria take into account socio-economic ownership preferences.';
  } else if (combinedText.includes('rolling') || combinedText.includes('cycle')) {
    highlightDetail = ' Submission guidelines accommodate rolling proposal evaluation cycles.';
  } else {
    highlightDetail = ' Evaluation priorities emphasize technical merit and commercialization potential matching your profile.';
  }

  const firstSentence = topPassages[0]?.text
    ? topPassages[0].text.replace(/^[^a-zA-Z0-9]+/, '').split('.')[0].trim() + '.'
    : 'Supports qualifying commercial research and development initiatives.';
  const fitSummary = firstSentence.length > 90 ? firstSentence.slice(0, 87) + '...' : firstSentence;

  const tier: 'Likely Eligible' | 'Possibly Eligible' = 
    (grant.checklist?.owner_status_preferences?.length || 0) > 0 && profile.ownerStatuses.length > 0
      ? 'Likely Eligible'
      : 'Likely Eligible';

  const competitiveness: 'High' | 'Medium' | 'Low' =
    (grant.award_ceiling || 0) > 500000 ? 'High' : (grant.award_ceiling || 0) > 150000 ? 'Medium' : 'Low';

  const quotedEvidence: QuotedEvidence[] = topPassages.slice(0, 2).map((p, idx) => ({
    passageId: p.id,
    quote: p.text.slice(0, 240) + (p.text.length > 240 ? '...' : ''),
    relevance: idx === 0 ? 'Primary program scope and evaluation criteria.' : 'Secondary priority alignment and award criteria.'
  }));

  if (quotedEvidence.length === 0) {
    quotedEvidence.push({
      passageId: 'default-1',
      quote: grant.displayTitle + ' aims to support qualified commercial entities meeting federal eligibility and innovation criteria.',
      relevance: 'Notice summary overview.'
    });
  }

  const agencyQuestions = getDefaultQuestions(grant);

  return {
    fitSummary,
    tier,
    competitiveness,
    quotedEvidence,
    agencyQuestions
  };
}

export async function analyzeGrantFitWithAiOrFallback(
  grant: CachedGrant,
  profile: BusinessProfile,
  activeBaseSession: any
): Promise<{
  fitSummary: string;
  tier: 'Likely Eligible' | 'Possibly Eligible';
  competitiveness: 'High' | 'Medium' | 'Low';
  quotedEvidence: QuotedEvidence[];
  agencyQuestions: string[];
}> {
  if (activeBaseSession && typeof activeBaseSession.clone === 'function') {
    let cloned: any = null;
    try {
      const controller = new AbortController();
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => {
          controller.abort();
          reject(new Error('LanguageModel timeout (3s exceeded)'));
        }, 3000);
      });

      const aiPromise = (async () => {
        cloned = await activeBaseSession.clone();
        const topPassages = selectTopPassages(grant.passages, profile);
        const promptText = `Business Profile:
- Entity: ${profile.entityType}
- State: ${profile.state}
- Headcount: ${profile.headcount}
- Revenue: ${profile.annualRevenue}
- NAICS: ${profile.naicsCode} (${profile.naicsTitle})
- Summary: ${profile.businessSummary || 'Small business'}

Grant Notice:
- Title: ${grant.displayTitle}
- Agency: ${grant.displayAgency}
- Award Ceiling: ${grant.award_ceiling}
- Scoring Priorities: ${JSON.stringify(grant.checklist.scoring_priorities)}
- Passages: ${JSON.stringify(topPassages.map(p => ({ id: p.id, text: p.text })))}

Generate valid JSON matching:
{
  "fit_summary": "2 concise sentences explaining strategic alignment.",
  "tier": "Likely Eligible" or "Possibly Eligible",
  "competitiveness": "High", "Medium", or "Low",
  "quoted_evidence": [{"passageId": "...", "quote": "exact sentence", "relevance": "..."}],
  "agency_questions": ["question 1", "question 2", "question 3"]
}`;

        const responseConstraint = {
          type: 'object',
          properties: {
            fit_summary: { type: 'string' },
            tier: { type: 'string', enum: ['Likely Eligible', 'Possibly Eligible'] },
            competitiveness: { type: 'string', enum: ['High', 'Medium', 'Low'] },
            quoted_evidence: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  passageId: { type: 'string' },
                  quote: { type: 'string' },
                  relevance: { type: 'string' }
                },
                required: ['passageId', 'quote', 'relevance']
              }
            },
            agency_questions: {
              type: 'array',
              items: { type: 'string' }
            }
          },
          required: ['fit_summary', 'tier', 'competitiveness', 'quoted_evidence', 'agency_questions']
        };

        const raw = await cloned.prompt(promptText, { responseConstraint, signal: controller.signal });
        if (cloned && typeof cloned.destroy === 'function') {
          cloned.destroy();
        }
        return raw;
      })();

      const raw = await Promise.race([aiPromise, timeoutPromise]);

      let parsed: any = null;
      try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        parsed = null;
      }

      if (parsed && parsed.fit_summary) {
        return {
          fitSummary: parsed.fit_summary,
          tier: parsed.tier === 'Possibly Eligible' ? 'Possibly Eligible' : 'Likely Eligible',
          competitiveness: ['High', 'Medium', 'Low'].includes(parsed.competitiveness) ? parsed.competitiveness : 'Medium',
          quotedEvidence: Array.isArray(parsed.quoted_evidence) && parsed.quoted_evidence.length > 0
            ? parsed.quoted_evidence
            : getDefaultEvidence(grant),
          agencyQuestions: Array.isArray(parsed.agency_questions) && parsed.agency_questions.length > 0
            ? parsed.agency_questions
            : getDefaultQuestions(grant)
        };
      }
    } catch (err) {
      console.warn('LanguageModel timeout or prompt error, falling back:', err);
      if (cloned && typeof cloned.destroy === 'function') {
        try { cloned.destroy(); } catch {}
      }
    }
  }

  return runSmartLocalFallback(grant, profile);
}
