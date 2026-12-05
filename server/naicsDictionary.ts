import fs from 'fs';
import path from 'path';

export interface NaicsDictionaryItem {
  code: string;
  title: string;
  level?: string;
  slug?: string;
  description?: string;
  examples?: string[];
  exclusions?: string[];
  crossRefs?: string[];
  parent?: string | null;
  sic?: string[];
  keywords?: string[];
  sizeStandard?: any;
}

let cachedNaicsMap: Map<string, string> | null = null;
let cachedNaicsItems: NaicsDictionaryItem[] | null = null;

function loadNaicsData(): { map: Map<string, string>; list: NaicsDictionaryItem[] } {
  if (cachedNaicsMap && cachedNaicsItems) {
    return { map: cachedNaicsMap, list: cachedNaicsItems };
  }

  const filePath = path.resolve(process.cwd(), 'naics-2022.json');
  const map = new Map<string, string>();
  const list: NaicsDictionaryItem[] = [];

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') {
          const rawCode = String(item.code || item.naics_code || '').replace(/[^0-9]/g, '');
          const title = String(item.title || item.description || item.name || '').trim();
          if (rawCode.length === 6 && /^\d{6}$/.test(rawCode)) {
            map.set(rawCode, title || 'Industry Classification');
            list.push({
              ...item,
              code: rawCode,
              title: title || 'Industry Classification',
              examples: Array.isArray(item.examples) ? item.examples : [],
              exclusions: Array.isArray(item.exclusions) ? item.exclusions : [],
              keywords: Array.isArray(item.keywords) ? item.keywords : [],
            });
          }
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [key, val] of Object.entries(parsed)) {
        const rawCode = String(key).replace(/[^0-9]/g, '');
        const title = String(val || '').trim();
        if (rawCode.length === 6 && /^\d{6}$/.test(rawCode)) {
          map.set(rawCode, title || 'Industry Classification');
          list.push({
            code: rawCode,
            title: title || 'Industry Classification',
            level: 'code',
            slug: rawCode,
            description: title,
            examples: [],
            exclusions: [],
            parent: null,
            keywords: title.toLowerCase().split(/\s+/),
            sizeStandard: null,
          });
        }
      }
    }
  } catch (err) {
    console.error('Failed to load naics-2022.json on server:', err);
  }

  cachedNaicsMap = map;
  cachedNaicsItems = list;
  return { map, list };
}

export function getNaicsMap(): Map<string, string> {
  return loadNaicsData().map;
}

export function getNaicsItems(): NaicsDictionaryItem[] {
  return loadNaicsData().list;
}

export function findBestNaicsMatch(query: string): { code: string; title: string } {
  const { map, list } = loadNaicsData();
  const q = String(query || '').trim();
  if (!q) {
    return { code: '541511', title: 'Custom Computer Programming Services' };
  }

  // 1. Check for explicit 6-digit code in query
  const codeMatch = q.match(/\b\d{6}\b/)?.[0];
  if (codeMatch && map.has(codeMatch)) {
    return { code: codeMatch, title: map.get(codeMatch)! };
  }

  // 2. Keyword-overlap search across NAICS items
  const tokens = q.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(t => t.length > 2);
  let bestScore = -1;
  let bestCode = '541511';
  let bestTitle = 'Custom Computer Programming Services';

  for (const item of list) {
    let score = 0;
    const itemText = `${item.code} ${item.title} ${(item.keywords || []).join(' ')} ${(item.examples || []).join(' ')} ${item.description || ''}`.toLowerCase();
    
    for (const token of tokens) {
      if (itemText.includes(token)) {
        score += token.length > 4 ? 2 : 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCode = item.code;
      bestTitle = item.title;
    }
  }

  return { code: bestCode, title: bestTitle };
}

export function validateAndEnrichNaics(rawCode: string, rawTitle: string, description = ''): { code: string; title: string } {
  const map = getNaicsMap();
  const extractedCode = String(rawCode || '').match(/\b\d{6}\b/)?.[0];

  if (extractedCode && map.has(extractedCode)) {
    return {
      code: extractedCode,
      title: map.get(extractedCode) || rawTitle || 'Industry Classification',
    };
  }

  // Fallback: search by combined title and description
  const query = `${rawTitle} ${description}`.trim();
  return findBestNaicsMatch(query);
}

export function searchNaicsDictionary(query: string, limit = 50): NaicsDictionaryItem[] {
  const { list } = loadNaicsData();
  const q = query.trim().toLowerCase();
  if (!q) {
    return list.slice(0, limit);
  }

  const results: Array<{ item: NaicsDictionaryItem; score: number }> = [];

  for (const item of list) {
    let score = 0;
    const code = item.code.toLowerCase();
    const title = item.title.toLowerCase();
    const desc = (item.description || '').toLowerCase();
    const examples = (item.examples || []).join(' ').toLowerCase();
    const keywords = (item.keywords || []).join(' ').toLowerCase();

    if (code === q) {
      score += 100;
    } else if (code.startsWith(q)) {
      score += 50;
    } else if (code.includes(q)) {
      score += 25;
    }

    if (title.includes(q)) {
      score += 40;
    }

    if (keywords.includes(q)) {
      score += 30;
    }

    if (examples.includes(q)) {
      score += 20;
    }

    if (desc.includes(q)) {
      score += 10;
    }

    if (score > 0) {
      results.push({ item, score });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit).map((r) => r.item);
}
