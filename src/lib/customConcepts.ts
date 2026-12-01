/**
 * Vade v4.2 — Library-Derived & User-Customizable Clinical Concept Ontology.
 *
 * Automatically extracts specialty concepts from imported textbooks' TOCs and persists
 * user-defined clinical aliases locally so Vade adapts to Cardiology, Obstetrics,
 * Emergency Medicine, Internal Medicine, Pediatrics, and Surgery — 100% offline.
 */

import type { TextbookMeta } from '../types/vade';
import {
  CLINICAL_CONCEPT_ONTOLOGY,
  normalizeClinicalToken,
  resolveConceptsForQuery,
  tokenizeForInvertedIndex,
  type ClinicalConceptDefinition,
} from './clinicalOntology';

export const USER_CONCEPT_ALIASES_STORAGE_KEY = 'vade_user_concept_aliases_v1';

export interface UserConceptAliasEntry {
  id: string;
  title: string;
  aliases: string[];
  createdAt: number;
}

export interface DossierQuickPickChip {
  id: string;
  label: string;
  query: string;
  sourceLabel: string;
  kind: 'custom' | 'library' | 'ontology';
}

const GENERIC_TOC_TITLES_RX =
  /^(?:preface|foreword|acknowledg(?:e)?ments?|contents|table\s+of\s+contents|introduction|overview|summary|conclusion|references|bibliography|index|appendix|glossary|abbreviations|contributors?|dedication|copyright|title\s+page|front\s+matter|back\s+matter|part\s+[ivx0-9]+|section\s+[ivx0-9]+|chapter\s+\d+|unit\s+\d+|questions?|answers?|review\s+questions|case\s+stud(?:y|ies)|pages?\s+\d+[\s–-]*\d*)$/i;

export function cleanTopicTitleForConcept(rawTitle: string): string {
  return rawTitle
    .replace(/^(?:chapter|section|unit|part)\s+[ivxlcdm0-9]+[\s.:–-]+/i, '')
    .replace(/^\d+(?:\.\d+)*\.?\s+/, '')
    .replace(/\s*\(Part\s+\d+\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyConceptId(prefix: string, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
  return `${prefix}_${slug || 'concept'}`;
}

export function loadUserConceptAliases(): UserConceptAliasEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(USER_CONCEPT_ALIASES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is UserConceptAliasEntry =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          Array.isArray(item.aliases)
      )
      .map((item) => ({
        id: item.id,
        title: item.title.trim(),
        aliases: item.aliases
          .filter((a): a is string => typeof a === 'string')
          .map((a) => a.trim())
          .filter((a) => a.length >= 2),
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      }))
      .filter((item) => item.title.length >= 2);
  } catch {
    return [];
  }
}

export function saveUserConceptAliases(entries: UserConceptAliasEntry[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(USER_CONCEPT_ALIASES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function createUserConceptAliasEntry(
  title: string,
  aliasesText: string
): UserConceptAliasEntry | null {
  const cleanTitle = title.trim();
  if (cleanTitle.length < 2) return null;
  const aliases = Array.from(
    new Set(
      aliasesText
        .split(/[,;\n]+/)
        .map((a) => a.trim())
        .filter((a) => a.length >= 2)
    )
  );
  return {
    id: `${slugifyConceptId('custom', cleanTitle)}_${Date.now().toString(36).slice(-4)}`,
    title: cleanTitle,
    aliases,
    createdAt: Date.now(),
  };
}

/**
 * Automatically collects high-frequency / specialty topic titles from imported textbooks' TOCs
 * so Vade recognizes non-anesthesia specialties (e.g., Cardiology, OB, ICU, EM, IM) offline.
 */
export function deriveLibraryConceptsFromBooks(
  books: TextbookMeta[],
  maxConcepts = 80
): ClinicalConceptDefinition[] {
  const builtInTitles = new Set(
    CLINICAL_CONCEPT_ONTOLOGY.flatMap((c) => [
      c.title.toLowerCase(),
      ...c.aliases.map((a) => a.toLowerCase()),
    ])
  );

  const topicCounts = new Map<
    string,
    { title: string; count: number; bookIds: Set<string>; aliases: Set<string> }
  >();

  for (const book of books) {
    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const cleaned = cleanTopicTitleForConcept(topic.title);
      if (cleaned.length < 4 || cleaned.length > 72) continue;
      if (GENERIC_TOC_TITLES_RX.test(cleaned)) continue;

      const lower = cleaned.toLowerCase();
      if (builtInTitles.has(lower)) continue;

      const tokens = tokenizeForInvertedIndex(cleaned);
      if (tokens.length === 0) continue;

      // Key by normalized core phrase so minor punctuation differences across volumes collapse
      const key = tokens.slice(0, 4).join(' ');
      const existing = topicCounts.get(key);
      if (existing) {
        existing.count += 1;
        existing.bookIds.add(book.id);
        if (cleaned.length < existing.title.length) existing.title = cleaned;
        existing.aliases.add(lower);
      } else {
        const aliases = new Set<string>([lower]);
        // Extract parenthetical acronym if present, e.g. "Diabetic Ketoacidosis (DKA)" -> "dka"
        const parenMatch = /\(([A-Za-z0-9-]{2,10})\)/.exec(cleaned);
        if (parenMatch) {
          aliases.add(parenMatch[1].toLowerCase());
        }
        // Also add clean head phrase before ":" or "—"
        const head = cleaned.split(/[:—–-]/)[0]?.trim();
        if (head && head.length >= 4 && head.toLowerCase() !== lower) {
          aliases.add(head.toLowerCase());
        }
        topicCounts.set(key, {
          title: cleaned,
          count: 1,
          bookIds: new Set([book.id]),
          aliases,
        });
      }
    }
  }

  return Array.from(topicCounts.values())
    .sort((a, b) => b.bookIds.size - a.bookIds.size || b.count - a.count || a.title.length - b.title.length)
    .slice(0, maxConcepts)
    .map((entry) => ({
      id: slugifyConceptId('lib', entry.title),
      title: entry.title,
      category: 'specialty',
      drugClass: entry.bookIds.size > 1 ? `In ${entry.bookIds.size} Textbooks` : 'Library Topic',
      aliases: Array.from(entry.aliases),
      source: 'library',
    }));
}

/**
 * Combines library-derived TOC concepts and user-defined custom aliases into a single list
 * ready to pass into `setDynamicClinicalConcepts` and `intelligenceEngine.syncDynamicConcepts`.
 */
export function buildMergedDynamicConcepts(
  books: TextbookMeta[],
  userAliases: UserConceptAliasEntry[]
): ClinicalConceptDefinition[] {
  const libraryConcepts = deriveLibraryConceptsFromBooks(books, 80);

  const userConcepts: ClinicalConceptDefinition[] = [];
  for (const entry of userAliases) {
    const cleanTitle = entry.title.trim();
    if (cleanTitle.length < 2) continue;

    // If user's title matches an existing built-in concept, extend that concept's ID directly!
    const normTitle = normalizeClinicalToken(cleanTitle);
    const builtinMatch = CLINICAL_CONCEPT_ONTOLOGY.find(
      (c) =>
        c.id === cleanTitle.toLowerCase() ||
        c.title.toLowerCase() === cleanTitle.toLowerCase() ||
        c.aliases.some((a) => a.toLowerCase() === cleanTitle.toLowerCase() || normalizeClinicalToken(a) === normTitle)
    );

    if (builtinMatch) {
      userConcepts.push({
        ...builtinMatch,
        aliases: Array.from(new Set([cleanTitle.toLowerCase(), ...entry.aliases.map((a) => a.toLowerCase())])),
        source: 'custom',
      });
    } else {
      userConcepts.push({
        id: entry.id,
        title: cleanTitle,
        category: 'specialty',
        drugClass: 'Custom Clinical Term',
        aliases: Array.from(new Set([cleanTitle.toLowerCase(), ...entry.aliases.map((a) => a.toLowerCase())])),
        source: 'custom',
      });
    }
  }

  return [...libraryConcepts, ...userConcepts];
}

/**
 * Generates tappable quick-pick chips for Concept Dossier & Global Search directly from
 * the user's custom aliases, imported textbooks' TOCs, and matched clinical concepts
 * so users never land on a dead empty screen.
 */
export function buildDossierQuickPickChips(
  books: TextbookMeta[],
  userAliases: UserConceptAliasEntry[] = [],
  limit = 10
): DossierQuickPickChip[] {
  const chips: DossierQuickPickChip[] = [];
  const seenLabels = new Set<string>();

  const pushChip = (chip: DossierQuickPickChip) => {
    const key = chip.label.toLowerCase().trim();
    if (!key || seenLabels.has(key) || chips.length >= limit) return;
    seenLabels.add(key);
    chips.push(chip);
  };

  // 1. User-defined custom concepts first (reflects user's own specialty)
  for (const entry of userAliases.slice(0, 3)) {
    pushChip({
      id: `chip_custom_${entry.id}`,
      label: entry.title,
      query: entry.title,
      sourceLabel: 'Custom',
      kind: 'custom',
    });
  }

  // 2. Built-in clinical concepts that actually appear inside the user's imported book TOCs
  for (const book of books) {
    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const matched = resolveConceptsForQuery(topic.title);
      for (const concept of matched) {
        if (concept.source === 'library') continue;
        pushChip({
          id: `chip_ont_${concept.id}`,
          label: concept.title,
          query: concept.id,
          sourceLabel: `p. ${topic.startPage}`,
          kind: 'ontology',
        });
        if (chips.length >= Math.min(limit, 6)) break;
      }
      if (chips.length >= Math.min(limit, 6)) break;
    }
  }

  // 3. Direct library TOC topics (gives instant specialty coverage outside built-in concepts)
  for (const book of books) {
    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const cleaned = cleanTopicTitleForConcept(topic.title);
      if (cleaned.length < 4 || cleaned.length > 48) continue;
      if (GENERIC_TOC_TITLES_RX.test(cleaned)) continue;
      pushChip({
        id: `chip_lib_${book.id}_${topic.id}`,
        label: cleaned,
        query: cleaned,
        sourceLabel: `p. ${topic.startPage}`,
        kind: 'library',
      });
      if (chips.length >= limit) break;
    }
    if (chips.length >= limit) break;
  }

  // 4. Fallback high-yield clinical concepts if library has no books yet
  if (chips.length < 4) {
    for (const fallbackId of ['malignant_hyperthermia', 'sugammadex', 'last', 'propofol', 'bupivacaine']) {
      const def = CLINICAL_CONCEPT_ONTOLOGY.find((c) => c.id === fallbackId);
      if (def) {
        pushChip({
          id: `chip_fallback_${def.id}`,
          label: def.title,
          query: def.id,
          sourceLabel: def.drugClass ?? def.category,
          kind: 'ontology',
        });
      }
    }
  }

  return chips.slice(0, limit);
}
