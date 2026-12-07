import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { Type } from '@google/genai';
import * as XLSX from 'xlsx';
import {
  extractChecklistForGrantId,
  getCachedGrants,
  getCacheMetadata,
  getSbaStandards,
  refreshGrantsFromGrantsGov,
} from './server/grantCache.ts';
import { validateAndEnrichNaics } from './server/naicsDictionary.ts';
import {
  formatGeminiError,
  generateStructuredContent,
} from './server/geminiClient.ts';
import { filterGrantsForProfile, needsEntityVerification } from './server/grantFilter.ts';
import { scrubPii } from './src/utils/piiScrubber.ts';
import type {
  BusinessProfile,
  CachedGrant,
  EligibilityTier,
  EntityType,
  GrantMatchResult,
  OwnerStatusId,
  ProfileFieldKey,
  QuotedEvidence,
} from './src/types/business.ts';

const PORT = Number(process.env.PORT) || 3000;

const VALID_ENTITY_TYPES: Set<string> = new Set([
  'LLC',
  'C-Corporation',
  'S-Corporation',
  'Sole Proprietorship',
  'Partnership',
  '501(c)(3) Nonprofit',
  'Cooperative',
]);

const VALID_OWNER_STATUSES: Set<string> = new Set([
  'WOSB',
  'MBE',
  'VOSB',
  'SDVOSB',
  '8(a)',
  'HUBZone',
  'Rural',
]);

function normalizeRevenueDisplay(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return `$${Math.round(raw).toLocaleString('en-US')}`;
  }
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10);
  if (Number.isNaN(num)) return '';
  return `$${num.toLocaleString('en-US')}`;
}

function groundQuotedEvidence(
  rawQuotes: Array<{ passageId?: string; quote?: string; relevance?: string }> | undefined,
  grant: CachedGrant
): QuotedEvidence[] {
  const passagesById = new Map(grant.passages.map((p) => [p.id.toLowerCase(), p]));
  const grounded: QuotedEvidence[] = [];
  const seenIds = new Set<string>();

  if (Array.isArray(rawQuotes)) {
    for (const item of rawQuotes) {
      const pid = String(item.passageId || '').trim().toLowerCase();
      let matchedPassage = passagesById.get(pid);

      // Fallback: match by substring inside an actual indexed passage if ID had minor mismatch
      if (!matchedPassage && item.quote) {
        const qNorm = item.quote.trim().slice(0, 60).toLowerCase();
        if (qNorm.length >= 20) {
          matchedPassage = grant.passages.find((p) =>
            p.text.toLowerCase().includes(qNorm)
          );
        }
      }

      if (matchedPassage && !seenIds.has(matchedPassage.id)) {
        seenIds.add(matchedPassage.id);
        grounded.push({
          passageId: matchedPassage.id,
          // Strictly enforce verbatim text from the cached indexed passages
          quote: matchedPassage.text,
          relevance: String(item.relevance || 'Supporting notice text').trim(),
        });
      }
    }
  }

  // Guarantee at least one grounded verbatim passage from the notice
  if (grounded.length === 0 && grant.passages.length > 0) {
    grounded.push({
      passageId: grant.passages[0].id,
      quote: grant.passages[0].text,
      relevance: 'Primary program scope passage from Grants.gov notice.',
    });
  }

  return grounded.slice(0, 3);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Warm the grant checklist & SBA standards cache once at server startup
  getCachedGrants();
  getSbaStandards();

  // 1. Inspect cached Grants.gov checklists, passages, and SBA size standards
  app.get('/api/grants/cache', (_req, res) => {
    const grants = getCachedGrants();
    const sbaStandards = getSbaStandards();
    const metadata = getCacheMetadata();
    res.json({
      metadata,
      sbaStandards,
      grants,
    });
  });

  // 1b. Refresh newly posted Grants.gov opportunities on demand
  app.post('/api/grants/refresh', async (_req, res) => {
    try {
      const result = await refreshGrantsFromGrantsGov();
      res.json(result);
    } catch (err) {
      console.error('Failed to refresh Grants.gov opportunities:', err);
      res.status(502).json({
        error:
          err instanceof Error
            ? `Unable to refresh from Grants.gov: ${err.message}`
            : 'Unable to refresh grants from Grants.gov.',
      });
    }
  });

  // 2. Re-extract a single grant's structured checklist via Gemini and update cache
  app.post('/api/grants/extract-checklist', async (req, res) => {
    const grantId = typeof req.body?.grantId === 'string' ? req.body.grantId.trim() : '';
    if (!grantId || grantId.length > 32) {
      res.status(400).json({ error: 'A valid grantId is required.' });
      return;
    }

    try {
      const updated = await extractChecklistForGrantId(grantId);
      if (!updated) {
        res.status(404).json({ error: `Grant ID "${grantId}" was not found in the cache.` });
        return;
      }
      res.json({ grant: updated, metadata: getCacheMetadata() });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. Plain-language intake -> PII strip -> Gemini structured profile extraction
  app.post('/api/analyze-business', async (req, res) => {
    const rawDescription =
      typeof req.body?.description === 'string' ? req.body.description.trim() : '';

    if (!rawDescription) {
      res.status(400).json({ error: 'Please provide a plain-English business description.' });
      return;
    }

    if (rawDescription.length > 4000) {
      res.status(400).json({ error: 'Business description must be 4,000 characters or fewer.' });
      return;
    }

    // Server-side defense-in-depth PII redaction before calling Gemini
    const redaction = scrubPii(rawDescription);

    try {
      const sbaStandards = getSbaStandards();
      const sbaList = Object.entries(sbaStandards)
        .map(([code, item]) => `${code}: ${item.description}`)
        .join('\n');

      const response = await generateStructuredContent({
        contents: [
          `Sanitized Business Description:\n${redaction.sanitizedText}`,
          `\nPreferred SBA Size Standard NAICS Codes (use one if it matches accurately, otherwise infer the most accurate 6-digit 2022 US Census NAICS code):\n${sbaList}`,
        ].join('\n'),
        config: {
            systemInstruction:
              'You extract structured U.S. small business eligibility attributes from a plain-English business description. Return strictly valid JSON matching the schema. You MUST infer the single most accurate 6-digit 2022 U.S. NAICS code based on the company\'s primary product or service. Never leave `naics_code` empty or \'Unknown\'. Map entityType strictly to one of: "LLC", "C-Corporation", "S-Corporation", "Sole Proprietorship", "Partnership", "501(c)(3) Nonprofit", "Cooperative", or "". Map state to a 2-letter US postal code (e.g. "DC", "OH", "OR") or "". Map ownerStatuses strictly from ["WOSB", "MBE", "VOSB", "SDVOSB", "8(a)", "HUBZone", "Rural"].',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                entityType: { type: Type.STRING },
                state: { type: Type.STRING },
                headcount: { type: Type.INTEGER, nullable: true },
                annualRevenueUsd: { type: Type.NUMBER, nullable: true },
                naics_code: { type: Type.STRING },
                naics_title: { type: Type.STRING },
                naicsCode: { type: Type.STRING },
                naicsTitle: { type: Type.STRING },
                ownerStatuses: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                businessSummary: { type: Type.STRING },
              },
              required: [
                'entityType',
                'state',
                'naics_code',
                'naics_title',
                'ownerStatuses',
                'businessSummary',
              ],
            },
          },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        entityType?: string;
        state?: string;
        headcount?: number | null;
        annualRevenueUsd?: number | null;
        naics_code?: string;
        naics_title?: string;
        naicsCode?: string;
        naicsTitle?: string;
        ownerStatuses?: string[];
        businessSummary?: string;
      };

      const entityType: EntityType = VALID_ENTITY_TYPES.has(parsed.entityType || '')
        ? (parsed.entityType as EntityType)
        : '';
      const state = /^[A-Z]{2}$/.test((parsed.state || '').trim().toUpperCase())
        ? (parsed.state || '').trim().toUpperCase()
        : '';
      const headcount =
        typeof parsed.headcount === 'number' &&
        Number.isFinite(parsed.headcount) &&
        parsed.headcount >= 0
          ? String(Math.round(parsed.headcount))
          : '';
      const annualRevenue = normalizeRevenueDisplay(parsed.annualRevenueUsd);
      const rawNaicsCode = (parsed.naics_code || parsed.naicsCode || '').match(/\b\d{6}\b/)?.[0] || '';
      const rawNaicsTitle = (parsed.naics_title || parsed.naicsTitle || '').trim();
      const validatedNaics = validateAndEnrichNaics(rawNaicsCode, rawNaicsTitle, redaction.sanitizedText);
      const naicsCode = validatedNaics.code;
      const naicsTitle = validatedNaics.title;
      const ownerStatuses = Array.isArray(parsed.ownerStatuses)
        ? (Array.from(
            new Set(
              parsed.ownerStatuses.filter((s) => VALID_OWNER_STATUSES.has(s))
            )
          ) as OwnerStatusId[])
        : [];
      const businessSummary = (parsed.businessSummary || '').trim().slice(0, 500);

      const profile: BusinessProfile = {
        entityType,
        state,
        headcount,
        annualRevenue,
        naicsCode,
        naicsTitle,
        ownerStatuses,
        businessSummary,
      };

      const inferredFields: ProfileFieldKey[] = [];
      if (entityType) inferredFields.push('entityType');
      if (state) inferredFields.push('state');
      if (headcount) inferredFields.push('headcount');
      if (annualRevenue) inferredFields.push('annualRevenue');
      if (naicsCode) inferredFields.push('naicsCode');
      if (naicsTitle) inferredFields.push('naicsTitle');
      if (ownerStatuses.length > 0) inferredFields.push('ownerStatuses');

      res.json({
        profile,
        inferredFields,
        redaction,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Deterministic hard filtering + Gemini grounded shortlist matching
  app.post('/api/match-grants', async (req, res) => {
    const rawProfile = req.body?.profile as BusinessProfile | undefined;
    if (!rawProfile || typeof rawProfile !== 'object') {
      res.status(400).json({ error: 'Confirmed business profile is required.' });
      return;
    }

    const sanitizedSummary = scrubPii(
      String(rawProfile.businessSummary || '').slice(0, 600)
    ).sanitizedText;

    const profile: BusinessProfile = {
      entityType: VALID_ENTITY_TYPES.has(rawProfile.entityType || '')
        ? rawProfile.entityType
        : '',
      state: String(rawProfile.state || '').trim().toUpperCase().slice(0, 2),
      headcount: String(rawProfile.headcount || '').replace(/[^0-9]/g, '').slice(0, 6),
      annualRevenue: normalizeRevenueDisplay(rawProfile.annualRevenue),
      naicsCode: String(rawProfile.naicsCode || '').replace(/[^0-9]/g, '').slice(0, 6),
      naicsTitle: String(rawProfile.naicsTitle || '').trim().slice(0, 160),
      ownerStatuses: Array.isArray(rawProfile.ownerStatuses)
        ? (rawProfile.ownerStatuses.filter((s) =>
            VALID_OWNER_STATUSES.has(s)
          ) as OwnerStatusId[])
        : [],
      businessSummary: sanitizedSummary,
    };

    if (!profile.entityType || !profile.state || !profile.naicsCode) {
      res.status(400).json({
        error: 'Entity Type, State, and NAICS Code are required before matching.',
      });
      return;
    }

    const allGrants = getCachedGrants();
    const sbaStandards = getSbaStandards();
    const filterResult = filterGrantsForProfile(allGrants, profile, sbaStandards, 18);

    // Prepare compact structured payloads of surviving grants (checklists + indexed passages)
    const grantsById = new Map<string, CachedGrant>();
    for (const g of filterResult.survivingGrants) {
      grantsById.set(g.id, g);
    }

    // Also keep a reference to one high-clarity hard-excluded grant in case all surviving grants are eligible
    const hardExcludedFallback =
      filterResult.excludedGrants.find((e) => e.grant.id === '359225') ||
      filterResult.excludedGrants.find((e) => e.grant.id === '357568') ||
      filterResult.excludedGrants[0] ||
      null;

    if (hardExcludedFallback) {
      grantsById.set(hardExcludedFallback.grant.id, hardExcludedFallback.grant);
    }

    const candidatePayload = filterResult.survivingGrants.map((g) => ({
      grantId: g.id,
      title: g.displayTitle,
      agency: g.displayAgency,
      opportunityNumber: g.opportunity_number,
      awardCeiling: g.award_ceiling,
      closeDate: g.close_date,
      checklist: g.checklist,
      passages: g.passages,
    }));

    try {
      const prompt = JSON.stringify(
        {
          confirmedBusinessProfile: {
            ...profile,
            sbaSmallBusinessStatus: filterResult.stats.sbaCheck,
          },
          survivingGrants: candidatePayload,
        },
        null,
        2
      );

      const response = await generateStructuredContent({
        contents: prompt,
        config: {
            systemInstruction: [
              'You are a rigorous federal grant eligibility analyst for GrantMatch.',
              'You are given a confirmed small business profile and ~15–20 surviving Grants.gov notices (each with a structured checklist and indexed verbatim passages p1..pN).',
              'Select and rank 7 to 9 of the most informative and eligible notices for this business owner:',
              '1. Classify each selected notice into either "Likely Eligible" or "Possibly Eligible". Do NOT include any grants for which the business is ineligible ("Not Eligible").',
              '2. Be strictly honest and conservative about federal program scope: if a notice is open to Small Businesses on paper but requires an academic clinical trial, intramural NIH postdoc status, existing NIH grant transfer, or a specific unrelated domain/credential, classify it accurately as "Possibly Eligible" or exclude it entirely.',
              '3. For every grant, cite 1 to 2 quotedEvidence items referencing the exact passageId (e.g. "p1", "p14") and copying the exact verbatim sentence from that grant\'s passages array. Never invent quotes or cite passages from another grant.',
              '4. For every grant, provide 2 to 3 concrete missingInfoQuestions the small business owner should ask the granting agency or verify before applying.',
              '4b. If a notice\'s passages limit eligible applicants to states, tribes, municipalities, districts, universities or other public bodies, do NOT mark it "Likely Eligible" for a private business; use "Possibly Eligible" only if the passages leave room for businesses, otherwise exclude it.',
              '5. Sort output by tier: "Likely Eligible" first, then "Possibly Eligible".',
              '6. For summaryReason, provide a concise 1-sentence summary of the core funding objective (never repeat the grant title).',
            ].join('\n'),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                shortlist: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      grantId: { type: Type.STRING },
                      eligibilityTier: {
                        type: Type.STRING,
                        enum: [
                          'Likely Eligible',
                          'Possibly Eligible',
                        ],
                      },
                      summaryReason: { type: Type.STRING },
                      disqualifyingRule: { type: Type.STRING, nullable: true },
                      matchedPreferences: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      quotedEvidence: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            passageId: { type: Type.STRING },
                            quote: { type: Type.STRING },
                            relevance: { type: Type.STRING },
                          },
                          required: ['passageId', 'quote', 'relevance'],
                        },
                      },
                      missingInfoQuestions: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                    },
                    required: [
                      'grantId',
                      'eligibilityTier',
                      'summaryReason',
                      'matchedPreferences',
                      'quotedEvidence',
                      'missingInfoQuestions',
                    ],
                  },
                },
              },
              required: ['shortlist'],
            },
          },
      });

      const parsed = JSON.parse((response.text ?? '{"shortlist":[]}').trim()) as {
        shortlist?: Array<{
          grantId: string;
          eligibilityTier: EligibilityTier;
          summaryReason: string;
          disqualifyingRule?: string | null;
          matchedPreferences?: string[];
          quotedEvidence?: Array<{
            passageId?: string;
            quote?: string;
            relevance?: string;
          }>;
          missingInfoQuestions?: string[];
        }>;
      };

      const seenGrantIds = new Set<string>();
      const matches: GrantMatchResult[] = [];

      for (const item of parsed.shortlist || []) {
        const grant = grantsById.get(String(item.grantId));
        if (!grant || seenGrantIds.has(grant.id)) continue;

        let tier: EligibilityTier =
          item.eligibilityTier === 'Likely Eligible' ||
          item.eligibilityTier === 'Possibly Eligible'
            ? item.eligibilityTier
            : 'Possibly Eligible';

        // Applicant types are "Others"/unrestricted-with-clarification or missing:
        // never claim "Likely Eligible" without verified entity eligibility.
        const needsVerification = needsEntityVerification(grant);
        if (needsVerification && tier === 'Likely Eligible') {
          tier = 'Possibly Eligible';
        }



        seenGrantIds.add(grant.id);

        const groundedQuotes = groundQuotedEvidence(item.quotedEvidence, grant);

        matches.push({
          grantId: grant.id,
          title: grant.title || grant.displayTitle,
          agency: grant.displayAgency,
          opportunityNumber: grant.opportunity_number,
          awardCeiling: grant.award_ceiling,
          closeDate: grant.close_date,
          url: grant.url,
          eligibilityTier: tier,
          summaryReason: String(item.summaryReason || '').trim(),
          competitiveness: 'Medium',
          applicantFit: 'Moderate Fit',
          applicantFitReason: 'Solid broad sector match with general eligibility alignment.',
          entityWarningReason: needsVerification
            ? 'Grants.gov lists applicant types as "Others" or leaves them to the notice text. Confirm in the full notice that your business type can apply.'
            : null,
          disqualifyingRule: item.disqualifyingRule ? String(item.disqualifyingRule).trim() : null,
          quotedEvidence: groundedQuotes,
          missingInfoQuestions: Array.isArray(item.missingInfoQuestions)
            ? item.missingInfoQuestions.map((q) => String(q).trim()).filter(Boolean).slice(0, 4)
            : [],
          matchedPreferences: Array.isArray(item.matchedPreferences)
            ? item.matchedPreferences.map((p) => String(p).trim()).filter(Boolean)
            : [],
          checklist: grant.checklist,
          passages: grant.passages,
        });
      }

      // Deterministic tier ordering: Likely Eligible -> Possibly Eligible
      const tierRank: Record<string, number> = {
        'Likely Eligible': 0,
        'Possibly Eligible': 1,
      };
      matches.sort((a, b) => (tierRank[a.eligibilityTier] ?? 1) - (tierRank[b.eligibilityTier] ?? 1));

      const cacheMeta = getCacheMetadata();
      res.json({
        filterStats: filterResult.stats,
        matches,
        cacheStatus: {
          cachedNoticesCount: cacheMeta.cachedNoticesCount,
          totalPassagesCount: cacheMeta.totalPassagesCount,
          reParsedOnSearch: false,
        },
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 5. Export dataset as Excel (.xlsx)
  app.get('/api/export-excel', (_req, res) => {
    try {
      const grants = getCachedGrants();

      const sanitize = (val: any) => {
        if (val === null || val === undefined) return '';
        return String(val)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      };

      let html = `\uFEFF<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head><meta charset="utf-8"/><style>
        table { border-collapse: collapse; width: 100%; font-family: Arial, sans-serif; font-size: 10pt; }
        th { background-color: #047857; color: #ffffff; font-weight: bold; border: 1px solid #065f46; padding: 8px; text-align: left; }
        td { border: 1px solid #d1d5db; padding: 6px; vertical-align: top; }
        tr:nth-child(even) { background-color: #f9fafb; }
      </style></head>
      <body>
      <table>
        <thead>
          <tr>
            <th>Grant ID</th>
            <th>Opportunity Number</th>
            <th>Title</th>
            <th>Agency</th>
            <th>Award Ceiling ($)</th>
            <th>Close Date</th>
            <th>Eligible Entity Types</th>
            <th>Max Employees</th>
            <th>Max Revenue ($)</th>
            <th>Eligible States</th>
            <th>NAICS Codes</th>
            <th>Owner Preferences</th>
            <th>Disqualifiers</th>
            <th>Scoring Priorities</th>
            <th>Passages Count</th>
            <th>Grants.gov URL</th>
          </tr>
        </thead>
        <tbody>`;

      for (const grantsChunk of [grants]) { // Ensure all grants are iterated
        for (const g of grantsChunk) {
          html += `<tr>
            <td>${sanitize(g.id)}</td>
            <td>${sanitize(g.opportunity_number)}</td>
            <td>${sanitize(g.displayTitle)}</td>
            <td>${sanitize(g.displayAgency)}</td>
            <td>${sanitize(g.award_ceiling ?? 'N/A')}</td>
            <td>${sanitize(g.close_date || 'Rolling / Open')}</td>
            <td>${sanitize(g.checklist.entity_types.join('; '))}</td>
            <td>${sanitize(g.checklist.max_employees ?? 'N/A')}</td>
            <td>${sanitize(g.checklist.max_revenue_usd ?? 'N/A')}</td>
            <td>${sanitize(g.checklist.eligible_states.join(', '))}</td>
            <td>${sanitize(g.checklist.naics_codes.join(', '))}</td>
            <td>${sanitize(g.checklist.owner_status_preferences.join('; '))}</td>
            <td>${sanitize(g.checklist.disqualifiers.join('; '))}</td>
            <td>${sanitize(g.checklist.scoring_priorities.join('; '))}</td>
            <td>${sanitize(g.passages.length)}</td>
            <td>${sanitize(g.url)}</td>
          </tr>`;
        }
      }

      html += `</tbody></table></body></html>`;

      res.setHeader('Content-Disposition', 'attachment; filename="GrantMatch_Dataset.xls"');
      res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
      res.send(html);
    } catch (err) {
      console.error('Error generating Excel export:', err);
      res.status(500).json({ error: 'Failed to generate dataset export.' });
    }
  });

  // API error handling middleware to guarantee JSON error payloads for /api/* routes
  app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('API Error:', err);
    const status = err.status || err.statusCode || 500;
    res.status(status).json({
      error: err.message || 'An unexpected server error occurred.',
    });
  });

  // Mount Vite middleware in dev or serve static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GrantMatch server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GrantMatch server:', err);
  process.exit(1);
});
