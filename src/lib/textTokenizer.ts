/**
 * Lightweight, zero-bloat medical text tokenizer, UK/US orthography normalizer,
 * and bounded Damerau-Levenshtein typo matcher for Vade's full-text search index.
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'been', 'have', 'has', 'had', 'not', 'but', 'can', 'may', 'will', 'would',
  'could', 'should', 'into', 'onto', 'over', 'under', 'after', 'before',
  'during', 'between', 'within', 'without', 'through', 'about', 'above',
  'below', 'than', 'then', 'when', 'where', 'which', 'while', 'also', 'such',
  'these', 'those', 'their', 'there', 'they', 'them', 'more', 'most', 'less',
  'only', 'other', 'some', 'each', 'both', 'either', 'neither', 'very',
  'often', 'usually', 'generally', 'however', 'therefore', 'because', 'since',
  'although', 'though', 'used', 'using', 'patient', 'patients', 'clinical',
  'study', 'studies', 'figure', 'table', 'chapter', 'section', 'page',
]);

/** Common British -> American medical spelling canonicalizations for consistent search recall. */
const UK_TO_US_ORTHOGRAPHY: Array<[RegExp, string]> = [
  [/^anaesth/i, 'anesth'],
  [/^haem/i, 'hem'],
  [/^oedema/i, 'edema'],
  [/^oesophag/i, 'esophag'],
  [/^paediatr/i, 'pediatr'],
  [/^foet/i, 'fet'],
  [/^diarrhoea/i, 'diarrhea'],
  [/^dyspnoea/i, 'dyspnea'],
  [/^apnoea/i, 'apnea'],
  [/^hypoxaem/i, 'hypoxem'],
  [/^ischaem/i, 'ischem'],
  [/^hyperkalaem/i, 'hyperkalem'],
  [/^hypokalaem/i, 'hypokalem'],
  [/^hypercalcaem/i, 'hypercalcem'],
  [/^hypocalcaem/i, 'hypocalcem'],
  [/^hyperglycaem/i, 'hyperglycem'],
  [/^hypoglycaem/i, 'hypoglycem'],
  [/^hypernatraem/i, 'hypernatrem'],
  [/^hyponatraem/i, 'hyponatrem'],
  [/^leukaem/i, 'leukem'],
  [/^tumour/i, 'tumor'],
  [/^manoeuvre/i, 'maneuver'],
  [/^lignocaine$/i, 'lidocaine'],
  [/^adrenaline$/i, 'epinephrine'],
  [/^noradrenaline$/i, 'norepinephrine'],
  [/^suxamethonium$/i, 'succinylcholine'],
  [/^paracetamol$/i, 'acetaminophen'],
  [/^pethidine$/i, 'meperidine'],
  [/^frusemide$/i, 'furosemide'],
  [/^salbutamol$/i, 'albuterol'],
];

/** Normalizes a single token (lowercase, diacritics stripped, UK/US medical canonicalization). */
export function normalizeSearchToken(raw: string): string {
  let token = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  if (token.length < 2) return '';

  for (const [rx, replacement] of UK_TO_US_ORTHOGRAPHY) {
    if (rx.test(token)) {
      token = token.replace(rx, replacement);
      break;
    }
  }

  return token;
}

/** Tokenizes free text into normalized, stopword-filtered terms for BM25 / FTS5 indexing. */
export function tokenizeForSearchIndex(text: string): string[] {
  if (!text) return [];
  const rawMatches = text.match(/[A-Za-z0-9][A-Za-z0-9'-]{1,}/g);
  if (!rawMatches) return [];

  const tokens: string[] = [];
  for (let i = 0; i < rawMatches.length; i++) {
    const clean = normalizeSearchToken(rawMatches[i]);
    if (clean.length < 2) continue;
    if (/^\d+$/.test(clean)) continue;
    if (STOP_WORDS.has(clean)) continue;
    tokens.push(clean);
  }
  return tokens;
}

/**
 * Bounded Damerau-Levenshtein distance (returns maxDist + 1 early when exceeded).
 */
export function boundedEditDistance(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }

  return dp[m][n];
}

/**
 * Finds the best typo-corrected matches from an indexed vocabulary map (`token -> docFreq`).
 */
export function findFuzzyVocabMatches(
  rawToken: string,
  vocabDf: Record<string, number>,
  maxResults = 2
): string[] {
  const token = normalizeSearchToken(rawToken);
  if (token.length < 4) return [];
  const maxDist = token.length >= 7 ? 2 : 1;
  const firstChar = token[0];

  const scored: Array<{ term: string; dist: number; df: number }> = [];
  for (const term of Object.keys(vocabDf)) {
    if (term.length < 4) continue;
    if (Math.abs(term.length - token.length) > maxDist) continue;
    if (term[0] !== firstChar && maxDist === 1) continue;
    const dist = boundedEditDistance(token, term, maxDist);
    if (dist > 0 && dist <= maxDist) {
      scored.push({ term, dist, df: vocabDf[term] ?? 1 });
    }
  }

  scored.sort((a, b) => a.dist - b.dist || b.df - a.df);
  return scored.slice(0, maxResults).map((s) => s.term);
}
