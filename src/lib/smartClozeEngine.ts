/**
 * Vade v4.0 — Zero-AI Smart Cloze & Structured Q&A Flashcard Generator + Duplicate Detector.
 *
 * Deterministically parses any clinical highlight, note, or textbook fact into tappable
 * high-yield clinical entities (doses, thresholds, drugs, receptors, rescue actions),
 * generates Anki/Vade-compatible `{{c1::...}}` cloze cards or structured Q&A cards,
 * and warns about near-duplicate flashcards already in your FSRS deck.
 */

import type { BookArchetype, StudyCard } from '../types/vade';
import {
  CLINICAL_CONCEPT_ONTOLOGY,
  tokenizeForInvertedIndex,
} from './clinicalOntology';
import { getArchetypePolicy } from './bookArchetypeEngine';

export function getDefaultCardModeForArchetype(
  archetype?: BookArchetype
): 'cloze' | 'qa' {
  if (!archetype) return 'cloze';
  return getArchetypePolicy(archetype).defaultCardMode;
}

export type ClozeEntityCategory =
  | 'dose'
  | 'threshold'
  | 'drug'
  | 'mechanism'
  | 'crisis_action';

export interface ClozeCandidate {
  id: string;
  text: string;
  start: number;
  end: number;
  category: ClozeEntityCategory;
  categoryLabel: string;
  priority: number;
}

export interface ClozeRenderSegment {
  kind: 'text' | 'cloze';
  text: string;
  clozeIndex?: number;
}

export interface SimilarCardWarning {
  card: StudyCard;
  similarity: number; // 0..1
  overlapPercent: number;
}

const DOSE_SPAN_RX =
  /\b\d+(?:\.\d+)?(?:\s*[–-]\s*\d+(?:\.\d+)?)?\s*(?:mg\/kg\/(?:min|hr|h)|mcg\/kg\/(?:min|hr|h)|µg\/kg\/(?:min|hr|h)|ug\/kg\/(?:min|hr|h)|mg\/kg|mcg\/kg|µg\/kg|ug\/kg|mL\/kg|ml\/kg|U\/kg|IU\/kg|mg\/hr|mg\/h|mg\/min|mcg\/min|mg|mcg|µg|ug|mEq\/L|mmol\/L|mm\s*Hg|mmHg|cm\s*H2O|cmH2O|g\/dL|IU|MAC|%)(?:\s+(?:IV|IM|PO|SC|IT|bolus|infusion|epidural))?\b/gi;

const THRESHOLD_SPAN_RX =
  /(?:>=|<=|≥|≤|>|<)\s*\d+(?:\.\d+)?(?:\s*[–-]\s*\d+(?:\.\d+)?)?\s*(?:mm\s*Hg|mmHg|cm\s*H2O|cmH2O|mEq\/L|mmol\/L|g\/dL|mL\/kg|ml\/kg|%|sec|min|hr|h)?/gi;

const MECHANISM_SPAN_RX =
  /\b(?:RYR1|ryanodine receptor(?:s)?|GABA-?A receptor(?:s)?|NMDA receptor(?:s)?|alpha-?2 adrenergic|beta-?1 adrenergic|mu-?opioid receptor(?:s)?|sarcoplasmic reticulum|Hofmann elimination|plasma esterase(?:s)?|acetylcholinesterase|sodium channel(?:s)?|calcium channel(?:s)?|cyclodextrin|context-sensitive half-time|11-?beta-?hydroxylase|hypoxic pulmonary vasoconstriction)\b/gi;

const CRISIS_ACTION_SPAN_RX =
  /\b(?:Intralipid 20%|20% lipid emulsion|lipid emulsion|cricothyrotomy|Larson maneuver|Larson manoeuvre|first-line|drug of choice|absolutely contraindicated|contraindicated|black[- ]box warning|calcium gluconate|calcium chloride|tranexamic acid|dural puncture|blood patch|100%\s*O2|call for help|rapid sequence induction|awake fiberoptic|arterial line|central venous access|chest compressions|defibrillation)\b/gi;

// Pre-build a single case-insensitive regex for ontology drugs & high-yield clinical nouns
const ONTOLOGY_DRUG_ALIASES = Array.from(
  new Set(
    CLINICAL_CONCEPT_ONTOLOGY.flatMap((c) => c.aliases)
      .filter((a) => a.length >= 4 && !/^\d/.test(a))
      .sort((a, b) => b.length - a.length)
  )
);

const ONTOLOGY_ENTITY_RX = new RegExp(
  `\\b(?:${ONTOLOGY_DRUG_ALIASES.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'gi'
);

/**
 * Deterministically finds non-overlapping clinical entity spans inside a sentence or passage,
 * ordered by clinical recall priority (doses & thresholds first, then crisis actions, mechanisms, drugs).
 */
export function extractClozeCandidates(rawText: string): ClozeCandidate[] {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (text.length < 8) return [];

  interface RawSpan {
    text: string;
    start: number;
    end: number;
    category: ClozeEntityCategory;
    categoryLabel: string;
    priority: number;
  }

  const rawSpans: RawSpan[] = [];

  const collect = (
    rx: RegExp,
    category: ClozeEntityCategory,
    categoryLabel: string,
    priority: number
  ) => {
    const localRx = new RegExp(rx.source, rx.flags);
    let m: RegExpExecArray | null;
    while ((m = localRx.exec(text)) !== null) {
      const value = m[0].trim();
      if (value.length < 2) continue;
      rawSpans.push({
        text: value,
        start: m.index,
        end: m.index + m[0].length,
        category,
        categoryLabel,
        priority,
      });
    }
  };

  collect(THRESHOLD_SPAN_RX, 'threshold', 'Threshold', 104);
  collect(DOSE_SPAN_RX, 'dose', 'Dose', 100);
  collect(CRISIS_ACTION_SPAN_RX, 'crisis_action', 'Protocol', 88);
  collect(MECHANISM_SPAN_RX, 'mechanism', 'Mechanism', 82);
  collect(ONTOLOGY_ENTITY_RX, 'drug', 'Clinical Term', 74);

  // Resolve overlaps: higher priority wins, then longer span
  rawSpans.sort(
    (a, b) => b.priority - a.priority || (b.end - b.start) - (a.end - a.start) || a.start - b.start
  );

  const chosen: RawSpan[] = [];
  for (const span of rawSpans) {
    const overlaps = chosen.some((c) => span.start < c.end && span.end > c.start);
    if (!overlaps) {
      chosen.push(span);
    }
  }

  // Return sorted in left-to-right reading order with stable IDs
  chosen.sort((a, b) => a.start - b.start);
  return chosen.map((span, idx) => ({
    id: `cloze_${idx}_${span.start}`,
    ...span,
  }));
}

/**
 * Picks smart default candidate IDs to pre-select (top 1–2 highest-priority entities).
 */
export function selectDefaultClozeIds(candidates: ClozeCandidate[], maxDefault = 2): string[] {
  if (candidates.length === 0) return [];
  return [...candidates]
    .sort((a, b) => b.priority - a.priority || a.start - b.start)
    .slice(0, maxDefault)
    .map((c) => c.id);
}

const LEADING_BULLET_OR_FIELD_RX =
  /^(?:[•●▪▸▹◦‣⁃–—-]\s*|\d{1,2}[.)]\s*|(?:uses?|dose|doses|dosing|routes?|kinetics|metabolism|excretion|toxicity|effects?|cvs|rs|cns|gi|renal|avoid|caution|target|goal|note|warning|preop|intraop|postop)\s*:)/i;

function cleanClozeContextLabel(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/^(?:chapter|section|unit|part)\s+[ivxlcdm\d]+[:.\s–-]*/i, '')
    .replace(/^\d+(?:\.\d+)*[:.\s–-]*/, '')
    .replace(/\s*\(Part\s+\d+\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 3) return '';
  return cleaned.length > 48 ? `${cleaned.slice(0, 45).trimEnd()}…` : cleaned;
}

/**
 * Determines whether a short bullet/monograph fragment needs a `[Topic Title] — ` prefix
 * so the flashcard remains self-contained during FSRS review weeks later.
 */
export function resolveClozeContextPrefix(
  rawText: string,
  options?: {
    topicTitle?: string;
    contextBreadcrumb?: string[];
    archetype?: BookArchetype;
  }
): string {
  const topicLabel =
    cleanClozeContextLabel(options?.topicTitle) ||
    cleanClozeContextLabel(options?.contextBreadcrumb?.[options.contextBreadcrumb.length - 1]);
  if (!topicLabel) return '';

  const text = rawText.replace(/\s+/g, ' ').trim();
  const textLower = text.toLowerCase();
  const labelLower = topicLabel.toLowerCase();

  // Already contains the topic label (or its main 5+ char keyword)
  if (textLower.includes(labelLower)) return '';
  const keyWords = labelLower
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5 && !['anesthesia', 'anaesthesia', 'management', 'chapter', 'clinical'].includes(w));
  if (keyWords.length > 0 && keyWords.every((w) => textLower.includes(w))) {
    return '';
  }

  const isCompactArchetype =
    options?.archetype === 'pocket_handbook' ||
    options?.archetype === 'drug_monograph' ||
    options?.archetype === 'crisis_manual' ||
    options?.archetype === 'procedure_manual';

  const looksLikeBulletOrFragment =
    LEADING_BULLET_OR_FIELD_RX.test(text) ||
    text.length < 130 ||
    isCompactArchetype;

  if (!looksLikeBulletOrFragment) return '';
  return `[${topicLabel}] — `;
}

/**
 * Builds a clean Cloze Deletion flashcard (`front` contains `{{c1::...}}`, `back` has full text + clinical answer list).
 * Automatically prepends `[Topic Title] — ` to short or subject-less handbook/monograph bullet clozes so
 * cards are never orphaned during spaced-repetition review.
 */
export function buildClozeCard(
  rawText: string,
  candidates: ClozeCandidate[],
  selectedIds: Set<string>,
  noteContext?: string,
  contextOptions?: {
    topicTitle?: string;
    contextBreadcrumb?: string[];
    archetype?: BookArchetype;
  }
): { front: string; back: string } {
  const text = rawText.replace(/\s+/g, ' ').trim();
  const contextPrefix = resolveClozeContextPrefix(text, contextOptions);
  const active = candidates
    .filter((c) => selectedIds.has(c.id))
    .sort((a, b) => a.start - b.start);

  if (active.length === 0) {
    return {
      front: `${contextPrefix}${text}`,
      back: noteContext?.trim() || `${contextPrefix}${text}`,
    };
  }

  let frontBody = '';
  let cursor = 0;
  const answers: string[] = [];

  active.forEach((cand, idx) => {
    frontBody += text.slice(cursor, cand.start);
    frontBody += `{{c${idx + 1}::${cand.text}}}`;
    answers.push(cand.text);
    cursor = cand.end;
  });
  frontBody += text.slice(cursor);

  const front = `${contextPrefix}${frontBody}`;
  const fullContextText = `${contextPrefix}${text}`;
  const answerSummary = answers.join(' · ');
  const back = noteContext?.trim()
    ? `${answerSummary}\n\n${fullContextText}\n\nNote: ${noteContext.trim()}`
    : `${answerSummary}\n\n${fullContextText}`;

  return { front, back };
}

/**
 * Deterministically builds a concise Clinical Q&A flashcard tailored to both
 * the detected clinical entity and the textbook's structural archetype.
 */
export function buildStructuredQaCard(
  rawText: string,
  candidates: ClozeCandidate[],
  selectedIds: Set<string>,
  topicTitle?: string,
  archetype?: BookArchetype
): { front: string; back: string } {
  const text = rawText.replace(/\s+/g, ' ').trim();
  const active = candidates
    .filter((c) => selectedIds.has(c.id))
    .sort((a, b) => b.priority - a.priority);

  const subjectDrug =
    candidates.find((c) => c.category === 'drug')?.text ??
    topicTitle ??
    'this clinical scenario';
  const primary = active[0];

  // For Case & Problem Q&A books, lift an actual question verbatim if present in the excerpt
  if (archetype === 'case_qa') {
    const qMatch = text.match(/[^.!?]{14,175}\?/);
    if (qMatch) {
      const cleanQuestion = qMatch[0].replace(/^(?:[A-Z]\.|[0-9]{1,2}[.)])\s*/, '').trim();
      const remainder = text.replace(qMatch[0], '').trim();
      return {
        front: cleanQuestion,
        back: remainder || text,
      };
    }
  }

  if (!primary) {
    if (archetype === 'error_pearls') {
      return {
        front: topicTitle
          ? `What is the clinical pitfall in "${topicTitle}" and how do you avoid it?`
          : 'What is the key clinical pitfall described here and how do you prevent it?',
        back: text,
      };
    }
    if (archetype === 'crisis_manual') {
      return {
        front: topicTitle
          ? `Crisis drill (${topicTitle}): what is the immediate first-line rescue action?`
          : 'What is the immediate first-line rescue action in this crisis?',
        back: text,
      };
    }
    if (archetype === 'procedure_manual') {
      return {
        front: topicTitle
          ? `Perioperative plan for ${topicTitle}: key preop, intraop, or postop rule?`
          : 'What is the key perioperative management rule for this procedure?',
        back: text,
      };
    }
    if (archetype === 'drug_monograph') {
      return {
        front: topicTitle
          ? `Drug profile (${topicTitle}): key pharmacology, dosing, or toxicity rule?`
          : 'What is the key pharmacology or dosing rule for this agent?',
        back: text,
      };
    }
    return {
      front: topicTitle ? `Key clinical takeaway for ${topicTitle}?` : 'What is the key clinical takeaway?',
      back: text,
    };
  }

  let prompt = '';
  if (archetype === 'error_pearls') {
    prompt = `To avoid a common error with ${subjectDrug} (${topicTitle ?? 'clinical practice'}), what critical rule or value applies?`;
  } else if (archetype === 'crisis_manual') {
    prompt = `During ${topicTitle ?? subjectDrug}, what is the immediate rescue ${primary.category === 'dose' ? 'dose' : 'intervention'}?`;
  } else if (archetype === 'procedure_manual' && primary.category !== 'dose') {
    prompt = `For ${topicTitle ?? subjectDrug}, what key perioperative ${primary.category === 'threshold' ? 'target' : 'consideration'} governs management?`;
  } else if (archetype === 'drug_monograph') {
    switch (primary.category) {
      case 'dose':
        prompt = `Drug monograph (${subjectDrug}): what is the standard route and dose?`;
        break;
      case 'mechanism':
        prompt = `Drug monograph (${subjectDrug}): what is its mode of action or pharmacokinetic mechanism?`;
        break;
      default:
        prompt = `Drug monograph (${subjectDrug}): what key clinical effect, target, or toxicity must you recall?`;
        break;
    }
  } else {
    switch (primary.category) {
      case 'dose':
        prompt = `What is the recommended dose/regimen for ${subjectDrug} in this clinical context?`;
        break;
      case 'threshold':
        prompt = `What is the clinical threshold/target associated with ${subjectDrug}?`;
        break;
      case 'mechanism':
        prompt = `What is the mechanism or molecular target involved with ${subjectDrug}?`;
        break;
      case 'crisis_action':
        prompt = `What is the critical rescue intervention or rule for ${subjectDrug}?`;
        break;
      default:
        prompt = `Which clinical agent or concept is described: "${text.replace(primary.text, '[ ___ ]')}"?`;
        break;
    }
  }

  return {
    front: prompt,
    back: `${active.map((a) => a.text).join(' · ')} — ${text}`,
  };
}

/**
 * Detects whether a StudyCard front contains Vade/Anki cloze syntax `{{c1::...}}`.
 */
export function isClozeCardText(text: string): boolean {
  return /\{\{c\d+::[^}]+\}\}/i.test(text);
}

/**
 * Parses `{{c1::answer}}` syntax into structured segments for crisp 4-theme UI rendering
 * (masked as `[ … ]` before reveal, highlighted answer text upon reveal).
 */
export function parseClozeSegments(text: string): ClozeRenderSegment[] {
  const segments: ClozeRenderSegment[] = [];
  const rx = /\{\{c(\d+)::([^}]+)\}\}/gi;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = rx.exec(text)) !== null) {
    if (m.index > lastIndex) {
      segments.push({ kind: 'text', text: text.slice(lastIndex, m.index) });
    }
    segments.push({
      kind: 'cloze',
      clozeIndex: Number(m[1]) || 1,
      text: m[2].trim(),
    });
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: 'text', text: text.slice(lastIndex) });
  }

  return segments;
}

/**
 * Strips `{{c1::...}}` wrappers so token comparison and exports see clean prose.
 */
export function stripClozeSyntax(text: string): string {
  return text.replace(/\{\{c\d+::([^}]+)\}\}/gi, '$1');
}

/**
 * Fast deterministic near-duplicate & overlap detector against existing flashcards.
 * Uses canonical clinical token Jaccard similarity so you avoid creating redundant FSRS cards.
 */
export function detectSimilarExistingCards(
  proposedFront: string,
  proposedBack: string,
  existingCards: StudyCard[],
  threshold = 0.48,
  limit = 3
): SimilarCardWarning[] {
  const proposedTokens = new Set(
    tokenizeForInvertedIndex(`${stripClozeSyntax(proposedFront)} ${stripClozeSyntax(proposedBack)}`)
  );
  if (proposedTokens.size < 3 || existingCards.length === 0) return [];

  const warnings: SimilarCardWarning[] = [];

  for (const card of existingCards) {
    const cardTokens = new Set(
      tokenizeForInvertedIndex(`${stripClozeSyntax(card.front)} ${stripClozeSyntax(card.back)}`)
    );
    if (cardTokens.size < 3) continue;

    let intersection = 0;
    for (const t of proposedTokens) {
      if (cardTokens.has(t)) intersection += 1;
    }
    if (intersection < 2) continue;

    const union = proposedTokens.size + cardTokens.size - intersection;
    const jaccard = intersection / Math.max(1, union);
    const containment = intersection / Math.min(proposedTokens.size, cardTokens.size);
    const similarity = Math.max(jaccard, containment * 0.88);

    if (similarity >= threshold) {
      warnings.push({
        card,
        similarity,
        overlapPercent: Math.min(100, Math.round(similarity * 100)),
      });
    }
  }

  warnings.sort((a, b) => b.similarity - a.similarity);
  return warnings.slice(0, limit);
}
