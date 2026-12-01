import type {
  AiGroundingSource,
  BookBibliographicInfo,
  MedicalReferenceContext,
  ReadingGranularity,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import { buildPublicMedicalQuery } from './passageIntelligence';
import { sanitizeExternalLinkUrl } from './pdfInternalLinks';

export const GRANULARITY_STORAGE_KEY = 'vade_reading_granularity_v1';

export function loadReadingGranularity(): ReadingGranularity {
  try {
    if (typeof localStorage === 'undefined') return 'passage';
    const raw = localStorage.getItem(GRANULARITY_STORAGE_KEY);
    if (raw === 'passage' || raw === 'subsection' || raw === 'topic') {
      return raw;
    }
  } catch {
    // Ignore private browsing errors
  }
  return 'passage';
}

export function saveReadingGranularity(granularity: ReadingGranularity): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(GRANULARITY_STORAGE_KEY, granularity);
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return null;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function isLikelyMedicalWikiSummary(title: string, extract: string, query: string): boolean {
  const combined = `${title} ${extract}`.toLowerCase();
  if (/\bmay refer to\b|\bdisambiguation\b|\bfilm\b|\balbum\b|\bsong\b|\bnovel\b|\bvideo game\b|\btelevision\b/.test(combined)) {
    return false;
  }
  const clinicalCue =
    /\b(anesthes|anaesthes|clinical|medical|medicine|patient|syndrome|disease|disorder|drug|medication|receptor|pharmacology|ventilat|airway|intubat|hemodynamic|cardiac|pulmonary|renal|hepatic|neurolog|infusion|dose|bolus|blockade|blood|oxygen|arterial|venous|surgery|surgical|perioperative|critical care|intensive care|muscle|nerve|heart|lung|brain|pain|toxicity|shock|sepsis|coagulation|transfusion|obstetric|pediatric)\b/i;

  if (clinicalCue.test(combined)) return true;

  // Accept exact title overlap if query has 2+ words
  const qWords = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  if (qWords.length >= 2) {
    const hits = qWords.filter((w) => combined.includes(w)).length;
    return hits / qWords.length >= 0.7;
  }
  return false;
}

/**
 * Queries free, zero-key, CORS-enabled public medical APIs directly from the client
 * (works identically on Web AND standalone Capacitor Android APKs):
 *  1. NLM Clinical Tables API (Conditions & RxTerms)
 *  2. Wikipedia Opensearch + REST Summary API
 * Gracefully degrades to null when offline or when no clean clinical match exists.
 */
export async function fetchPublicMedicalContext(
  params: {
    topic: Pick<TopicSection, 'title' | 'chapterTitle' | 'contextBreadcrumb'>;
  },
  signal?: AbortSignal
): Promise<MedicalReferenceContext | null> {
  const query = buildPublicMedicalQuery(
    params.topic.title,
    params.topic.contextBreadcrumb,
    params.topic.chapterTitle
  );
  if (query.length < 3) return null;

  const encoded = encodeURIComponent(query);
  const conditionsUrl = `https://clinicaltables.nlm.nih.gov/api/conditions/v3/search?terms=${encoded}&maxList=5`;
  const rxTermsUrl = `https://clinicaltables.nlm.nih.gov/api/rxterms/v3/search?terms=${encoded}&maxList=5`;
  const wikiSearchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encoded}&limit=3&format=json&origin=*`;

  const [condData, rxData, wikiSearch] = await Promise.all([
    fetchJsonWithTimeout<[number, string[], unknown, string[][]]>(conditionsUrl, 5000, signal),
    fetchJsonWithTimeout<[number, string[], unknown, string[][]]>(rxTermsUrl, 5000, signal),
    fetchJsonWithTimeout<[string, string[], string[], string[]]>(wikiSearchUrl, 5000, signal),
  ]);

  if (signal?.aborted) return null;

  const matchedConcepts: string[] = [];
  const pushConcept = (raw: string) => {
    const clean = raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (
      clean.length >= 3 &&
      clean.length <= 64 &&
      !matchedConcepts.some((c) => c.toLowerCase() === clean.toLowerCase())
    ) {
      matchedConcepts.push(clean);
    }
  };

  if (Array.isArray(condData?.[1])) {
    for (const item of condData[1].slice(0, 4)) {
      if (typeof item === 'string') pushConcept(item);
    }
  }
  if (Array.isArray(rxData?.[1])) {
    for (const item of rxData[1].slice(0, 4)) {
      if (typeof item === 'string') pushConcept(item);
    }
  }

  const sources: AiGroundingSource[] = [];
  if (matchedConcepts.length > 0) {
    sources.push({
      title: 'NLM Clinical Tables',
      uri: `https://clinicaltables.nlm.nih.gov/`,
    });
  }

  // Fetch Wikipedia REST summary for the best candidate title
  let summary: string | undefined;
  const wikiTitles = Array.isArray(wikiSearch?.[1]) ? wikiSearch[1] : [];
  for (const title of wikiTitles.slice(0, 2)) {
    if (!title || signal?.aborted) continue;
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      title.replace(/\s+/g, '_')
    )}`;
    const wikiPage = await fetchJsonWithTimeout<{
      title?: string;
      extract?: string;
      type?: string;
      content_urls?: { desktop?: { page?: string } };
    }>(summaryUrl, 5000, signal);

    if (
      wikiPage &&
      wikiPage.type !== 'disambiguation' &&
      typeof wikiPage.extract === 'string' &&
      wikiPage.extract.trim().length >= 40 &&
      isLikelyMedicalWikiSummary(wikiPage.title || title, wikiPage.extract, query)
    ) {
      // Keep to 2 crisp sentences (~280 chars max)
      const sentences = wikiPage.extract.trim().match(/(?:[^.!?]|\.(?=\d))+[.!?]+(?=\s|$)/g);
      const concise = sentences ? sentences.slice(0, 2).join(' ').trim() : wikiPage.extract.trim();
      summary = concise.length > 310 ? `${concise.slice(0, 307).trimEnd()}…` : concise;
      const pageUrl =
        sanitizeExternalLinkUrl(wikiPage.content_urls?.desktop?.page) ??
        `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      sources.unshift({
        title: `Wikipedia · ${wikiPage.title || title}`,
        uri: pageUrl,
      });
      if (matchedConcepts.length === 0 && wikiPage.title) {
        pushConcept(wikiPage.title);
      }
      break;
    }
  }

  if (!summary && matchedConcepts.length === 0) {
    return null;
  }

  return {
    summary,
    matchedConcepts: matchedConcepts.slice(0, 5),
    sources: sources.slice(0, 3),
    fetchedAt: Date.now(),
    queryUsed: query,
  };
}

/**
 * Deterministically maps textbook titles, subjects, and topic headings onto Vade's
 * curated Anesthesia & Critical Care rotation tags (works offline & online).
 */
export function inferRotationTagsFromMetadata(
  textCorpus: string,
  allowedTags: readonly string[]
): string[] {
  const lower = textCorpus.toLowerCase();
  const scores: Array<{ tag: string; score: number }> = [];

  const keywordMap: Record<string, RegExp> = {
    'Cardiothoracic Anesthesia': /\b(cardiac|cardiothoracic|bypass|cpb|valvular|aortic|mitral|coronary|tee)\b/i,
    'Neuroanesthesia': /\b(neuroanesthes|intracranial|icp|craniotomy|cerebral|spinal cord|aneurysm)\b/i,
    'Obstetric Anesthesia': /\b(obstetric|parturient|cesarean|preeclampsia|epidural labor|maternal|fetal)\b/i,
    'Pediatric Anesthesia': /\b(pediatric|paediatric|neonate|neonatal|infant|congenital heart)\b/i,
    'Regional & Acute Pain': /\b(regional|nerve block|brachial plexus|neuraxial|spinal|epidural|ultrasound[- ]guided|local anesthetic)\b/i,
    'Chronic Pain Medicine': /\b(chronic pain|neuropathic|opioid rotation|interventional pain|complex regional)\b/i,
    'ICU / Critical Care': /\b(critical care|intensive care|icu|sepsis|septic shock|ards|vasopressor|multi[- ]organ)\b/i,
    'Trauma & Burn Anesthesia': /\b(trauma|burn|resuscitation|massive transfusion|hemorrhagic shock)\b/i,
    'Transplant Anesthesia': /\b(transplant|liver transplant|orthotopic|reperfusion|donor)\b/i,
    'Thoracic & OLV': /\b(thoracic|one[- ]lung|double[- ]lumen|bronchial blocker|pneumonectomy|lobectomy)\b/i,
    'Ambulatory / NORA': /\b(ambulatory|outpatient|day surgery|nora|non[- ]operating room|sedation)\b/i,
    'Vascular Anesthesia': /\b(vascular|carotid|endarterectomy|aaa|aortic cross[- ]clamp)\b/i,
    'Bariatric & ENT': /\b(bariatric|obese|obesity|sleep apnea|osa|ent|laryngeal|tracheostomy)\b/i,
    'Geriatric Anesthesia': /\b(geriatric|elderly|delirium|frailty|postoperative cognitive)\b/i,
    'Airway Management': /\b(airway|intubation|laryngoscop|supraglottic|cricothyrotomy|difficult airway)\b/i,
    'Pharmacology & TIVA': /\b(pharmacology|pharmacokinetic|tiva|propofol|volatile|neuromuscular|opioid|sugammadex)\b/i,
    'Hemodynamics & Shock': /\b(hemodynamic|shock|preload|afterload|cardiac output|inotrope|vasopressor)\b/i,
    'Mechanical Ventilation': /\b(mechanical ventilation|ventilator|peep|tidal volume|driving pressure|oxygenation)\b/i,
    'Acid-Base & Fluids': /\b(acid[- ]base|fluid|electrolyte|crystalloid|colloid|anion gap|bicarbonate)\b/i,
    'Coagulation & Transfusion': /\b(coagulation|transfusion|hemostasis|thromboelastography|teg|rotem|anticoagul)\b/i,
    'POCUS & TEE': /\b(pocus|ultrasound|echocardiography|tee|tte|point[- ]of[- ]care)\b/i,
    'Perioperative Crises': /\b(malignant hyperthermia|crisis|anaphylaxis|local anesthetic systemic toxicity|last|cardiac arrest|acls)\b/i,
    'Monitoring & Physics': /\b(monitoring|capnography|pulse oximetry|anesthesia machine|vaporizer|physics)\b/i,
    'Preoperative Assessment': /\b(preoperative|preanesthetic|asa physical status|risk stratification|fasting)\b/i,
    'Neuromuscular Blockade': /\b(neuromuscular|rocuronium|vecuronium|succinylcholine|sugammadex|train[- ]of[- ]four)\b/i,
    'PACU & Complications': /\b(pacu|postanesthesia|ponv|emergence|recovery room)\b/i,
    'Board Prep': /\b(miller|barash|morgan|mikhail|oxford handbook|compendium|board|review|essentials of anesthesiology)\b/i,
  };

  for (const tag of allowedTags) {
    const rx = keywordMap[tag];
    if (rx) {
      const globalRx = new RegExp(rx.source, 'gi');
      const hits = lower.match(globalRx)?.length ?? 0;
      if (hits > 0) {
        scores.push({ tag, score: hits });
      }
    } else if (lower.includes(tag.toLowerCase())) {
      scores.push({ tag, score: 1 });
    }
  }

  scores.sort((a, b) => b.score - a.score);
  return scores.slice(0, 4).map((s) => s.tag);
}

/**
 * Looks up textbook bibliographic info via the free, zero-key Open Library Search API
 * (using extracted ISBN when available, otherwise cleaned textbook title), falling back
 * cleanly to deterministic local textbook metadata analysis when offline or unmatched.
 */
export async function fetchOpenLibraryBookInfo(
  params: {
    book: TextbookMeta;
    isbn?: string;
    allowedRotationTags: readonly string[];
    isOnline: boolean;
  },
  signal?: AbortSignal
): Promise<BookBibliographicInfo> {
  const { book, isbn, allowedRotationTags, isOnline } = params;
  const activeTitles = book.topics
    .filter((t) => !t.excluded)
    .slice(0, 24)
    .map((t) => t.title);

  const localCorpus = `${book.title} ${book.fileName} ${activeTitles.join(' ')}`;
  const localTags = inferRotationTagsFromMetadata(localCorpus, allowedRotationTags);

  if (isOnline) {
    const cleanTitle = book.title
      .replace(/\b\d+(?:st|nd|rd|th)\s+ed(?:ition)?\b/gi, '')
      .replace(/,?\s*2-?volume\s+set/gi, '')
      .replace(/[()[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const queryParam = isbn
      ? `isbn=${encodeURIComponent(isbn)}`
      : `q=${encodeURIComponent(cleanTitle)}`;
    const url = `https://openlibrary.org/search.json?${queryParam}&limit=3&fields=title,author_name,first_publish_year,publisher,subject,key,edition_count`;

    const data = await fetchJsonWithTimeout<{
      docs?: Array<{
        title?: string;
        author_name?: string[];
        first_publish_year?: number;
        publisher?: string[];
        subject?: string[];
        key?: string;
        edition_count?: number;
      }>;
    }>(url, 6000, signal);

    const bestDoc = data?.docs?.[0];
    if (bestDoc && bestDoc.title) {
      const authors = Array.isArray(bestDoc.author_name) ? bestDoc.author_name.slice(0, 3) : [];
      const publisher = Array.isArray(bestDoc.publisher) ? bestDoc.publisher[0] : undefined;
      const year = typeof bestDoc.first_publish_year === 'number' ? bestDoc.first_publish_year : undefined;
      const subjects = Array.isArray(bestDoc.subject) ? bestDoc.subject.slice(0, 8) : [];

      const enrichedTags = inferRotationTagsFromMetadata(
        `${localCorpus} ${bestDoc.title} ${subjects.join(' ')}`,
        allowedRotationTags
      );

      const editionBits = [
        authors.length > 0 ? authors.slice(0, 2).join(', ') : null,
        publisher,
        year ? String(year) : null,
        bestDoc.edition_count && bestDoc.edition_count > 1 ? `${bestDoc.edition_count} eds.` : null,
      ].filter(Boolean);

      const subjectSummary =
        subjects.length > 0
          ? `Covers ${subjects.slice(0, 4).join(', ')}.`
          : `Structured across ${book.topics.filter((t) => !t.excluded).length} active clinical sections (${book.totalPages} pages).`;

      const overview = [
        `${bestDoc.title}${authors.length > 0 ? ` by ${authors.slice(0, 2).join(' & ')}` : ''}.`,
        subjectSummary,
      ].join(' ');

      const safeOlUri =
        typeof bestDoc.key === 'string' && bestDoc.key.startsWith('/')
          ? sanitizeExternalLinkUrl(`https://openlibrary.org${bestDoc.key}`)
          : null;
      const sources: AiGroundingSource[] = safeOlUri
        ? [{ title: 'Open Library', uri: safeOlUri }]
        : [];

      return {
        overview: overview.slice(0, 300),
        editionContext: editionBits.join(' · ').slice(0, 90) || undefined,
        clinicalScope:
          enrichedTags[0] ||
          (subjects[0] ? subjects[0].slice(0, 50) : 'Clinical Medical Reference'),
        authors: authors.length > 0 ? authors : undefined,
        publisher,
        publishYear: year,
        isbn,
        suggestedRotationTags: enrichedTags.length > 0 ? enrichedTags : localTags,
        sources,
        fetchedAt: Date.now(),
      };
    }
  }

  // Offline or unmatched fallback: honest local structural summary
  const activeCount = book.topics.filter((t) => !t.excluded).length;
  const scopeLabel = localTags[0] || 'Clinical Reference Volume';
  const topSubjects = activeTitles.slice(0, 3).map((t) => t.replace(/^\d+\.\s*/, '')).join(', ');

  return {
    overview: topSubjects
      ? `${activeCount} active clinical sections across ${book.totalPages} pages, including ${topSubjects}.`
      : `${activeCount} active clinical sections across ${book.totalPages} pages stored locally for offline reading.`,
    editionContext: [isbn ? `ISBN ${isbn}` : null, `${book.totalPages} pp.`].filter(Boolean).join(' · '),
    clinicalScope: scopeLabel,
    isbn,
    suggestedRotationTags: localTags,
    sources: [],
    fetchedAt: Date.now(),
  };
}
