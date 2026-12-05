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

let cachedNaicsPromise: Promise<NaicsDictionaryItem[]> | null = null;
let cachedNaicsList: NaicsDictionaryItem[] = [];

export function fetchNaicsDictionary(): Promise<NaicsDictionaryItem[]> {
  if (cachedNaicsList.length > 0) {
    return Promise.resolve(cachedNaicsList);
  }
  if (cachedNaicsPromise) {
    return cachedNaicsPromise;
  }

  cachedNaicsPromise = fetch('/naics-2022.json')
    .then((res) => {
      if (!res.ok) throw new Error('Failed to load NAICS 2022 dictionary');
      return res.json();
    })
    .then((data: any) => {
      const list: NaicsDictionaryItem[] = [];
      if (Array.isArray(data)) {
        for (const item of data) {
          if (item && typeof item === 'object') {
            const rawCode = String(item.code || item.naics_code || '').replace(/[^0-9]/g, '');
            const title = String(item.title || item.description || item.name || '').trim();
            if (rawCode.length === 6 && /^\d{6}$/.test(rawCode)) {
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
      } else if (data && typeof data === 'object') {
        for (const [key, val] of Object.entries(data)) {
          const rawCode = String(key).replace(/[^0-9]/g, '');
          const title = String(val || '').trim();
          if (rawCode.length === 6 && /^\d{6}$/.test(rawCode)) {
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
      cachedNaicsList = list;
      return cachedNaicsList;
    })
    .catch((err) => {
      console.error('Failed to load NAICS dictionary:', err);
      return [];
    });

  return cachedNaicsPromise;
}

export function searchNaicsLocal(
  items: NaicsDictionaryItem[],
  query: string,
  limit = 50
): NaicsDictionaryItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items.slice(0, limit);
  }

  const results: Array<{ item: NaicsDictionaryItem; score: number }> = [];

  for (const item of items) {
    let score = 0;
    const code = item.code.toLowerCase();
    const title = item.title.toLowerCase();
    const desc = (item.description || '').toLowerCase();
    const keywords = (item.keywords || []).join(' ').toLowerCase();
    const examples = (item.examples || []).join(' ').toLowerCase();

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
