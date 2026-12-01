import type { RotationFocusState, StudyCard, TextbookMeta } from '../types/vade';

export const ROTATION_FOCUS_STORAGE_KEY = 'vade_rotation_focus_v1';

export type RotationTagCategoryId = 'subspecialties' | 'topics' | 'exams' | 'custom';

export interface RotationTagGroup {
  id: RotationTagCategoryId;
  label: string;
  shortLabel: string;
  tags: readonly string[];
}

export const ROTATION_TAG_GROUPS: readonly RotationTagGroup[] = [
  {
    id: 'subspecialties',
    label: 'Anesthesia Subspecialties',
    shortLabel: 'Subspecialties',
    tags: [
      'Cardiothoracic Anesthesia',
      'Neuroanesthesia',
      'Obstetric Anesthesia',
      'Pediatric Anesthesia',
      'Regional & Acute Pain',
      'Chronic Pain Medicine',
      'ICU / Critical Care',
      'Trauma & Burn Anesthesia',
      'Transplant Anesthesia',
      'Thoracic & OLV',
      'Ambulatory / NORA',
      'Vascular Anesthesia',
      'Bariatric & ENT',
      'Geriatric Anesthesia',
    ],
  },
  {
    id: 'topics',
    label: 'Core Anesthesia Topics',
    shortLabel: 'Core Topics',
    tags: [
      'Airway Management',
      'Pharmacology & TIVA',
      'Hemodynamics & Shock',
      'Mechanical Ventilation',
      'Acid-Base & Fluids',
      'Coagulation & Transfusion',
      'POCUS & TEE',
      'Perioperative Crises',
      'Monitoring & Physics',
      'Preoperative Assessment',
      'Neuromuscular Blockade',
      'PACU & Complications',
    ],
  },
  {
    id: 'exams',
    label: 'Exams & Board Prep',
    shortLabel: 'Exams',
    tags: [
      'Board Prep',
      'ABA Basic / Advanced',
      'EDAIC / FRCA',
      'ITE / In-Training',
      'Oral Boards / OSCE',
    ],
  },
] as const;

export const PRESET_ROTATION_TAGS: readonly string[] = ROTATION_TAG_GROUPS.flatMap(
  (group) => group.tags
);

export function normalizeRotationTag(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 36);
}

export function collectAllRotationTags(books: TextbookMeta[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const pushUnique = (tag: string) => {
    const clean = normalizeRotationTag(tag);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(clean);
    }
  };

  for (const book of books) {
    for (const tag of book.rotationTags ?? []) {
      pushUnique(tag);
    }
    for (const topic of book.topics) {
      for (const tag of topic.rotationTags ?? []) {
        pushUnique(tag);
      }
    }
  }

  for (const preset of PRESET_ROTATION_TAGS) {
    pushUnique(preset);
  }

  return ordered;
}

export function getGroupedRotationTags(books: TextbookMeta[]): RotationTagGroup[] {
  const presetKeys = new Set(PRESET_ROTATION_TAGS.map((t) => t.toLowerCase()));
  const customSeen = new Set<string>();
  const customTags: string[] = [];

  const maybeAddCustom = (tag: string) => {
    const clean = normalizeRotationTag(tag);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!presetKeys.has(key) && !customSeen.has(key)) {
      customSeen.add(key);
      customTags.push(clean);
    }
  };

  for (const book of books) {
    for (const tag of book.rotationTags ?? []) maybeAddCustom(tag);
    for (const topic of book.topics) {
      for (const tag of topic.rotationTags ?? []) maybeAddCustom(tag);
    }
  }

  const groups: RotationTagGroup[] = [];
  if (customTags.length > 0) {
    groups.push({
      id: 'custom',
      label: 'Custom Rotations',
      shortLabel: 'Custom',
      tags: customTags,
    });
  }
  for (const group of ROTATION_TAG_GROUPS) {
    groups.push(group);
  }
  return groups;
}

export function hasMatchingTag(tags: string[] | undefined, activeTag: string): boolean {
  if (!tags || tags.length === 0) return false;
  const target = activeTag.trim().toLowerCase();
  return tags.some((t) => t.trim().toLowerCase() === target);
}

/**
 * Filters books and topics to match the active rotation/exam focus tag.
 * If a textbook itself is tagged with `activeTag`, all its non-excluded topics qualify;
 * otherwise only topics explicitly tagged with `activeTag` remain active.
 */
export function filterBooksByRotation(
  books: TextbookMeta[],
  activeTag: string | null | undefined
): TextbookMeta[] {
  const cleanTag = activeTag ? normalizeRotationTag(activeTag) : '';
  if (!cleanTag) return books;

  const filtered: TextbookMeta[] = [];
  for (const book of books) {
    if (hasMatchingTag(book.rotationTags, cleanTag)) {
      filtered.push(book);
      continue;
    }
    const matchingTopics = book.topics.filter(
      (t) => !t.excluded && hasMatchingTag(t.rotationTags, cleanTag)
    );
    if (matchingTopics.length > 0) {
      filtered.push({
        ...book,
        topics: matchingTopics,
      });
    }
  }
  return filtered;
}

/**
 * Filters flashcards to those belonging to textbooks or chapters tagged with `activeTag`.
 */
export function filterCardsByRotation(
  cards: StudyCard[],
  books: TextbookMeta[],
  activeTag: string | null | undefined
): StudyCard[] {
  const cleanTag = activeTag ? normalizeRotationTag(activeTag) : '';
  if (!cleanTag) return cards;

  const bookMap = new Map<string, TextbookMeta>();
  for (const b of books) {
    bookMap.set(b.id, b);
  }

  return cards.filter((card) => {
    const book = bookMap.get(card.bookId);
    if (!book) return false;
    if (hasMatchingTag(book.rotationTags, cleanTag)) return true;
    const topic = book.topics.find((t) => t.id === card.topicId);
    return hasMatchingTag(topic?.rotationTags, cleanTag);
  });
}

/**
 * Calculates whole calendar days until an upcoming exam date (YYYY-MM-DD).
 * Returns null if no valid date is set, 0 if today, negative if passed.
 */
export function getDaysUntilExam(
  examDateIso: string | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!examDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(examDateIso)) return null;
  const [y, m, d] = examDateIso.split('-').map(Number);
  const examUtc = Date.UTC(y, m - 1, d);
  const nowDate = new Date(nowMs);
  const todayLocalAsUtc = Date.UTC(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  );
  if (!Number.isFinite(examUtc)) return null;
  return Math.round((examUtc - todayLocalAsUtc) / 86_400_000);
}

export function loadRotationFocusState(): RotationFocusState {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ROTATION_FOCUS_STORAGE_KEY) : null;
    if (!raw) return { activeTag: null };
    const parsed = JSON.parse(raw) as Partial<RotationFocusState>;
    return {
      activeTag: typeof parsed.activeTag === 'string' && parsed.activeTag.trim() ? parsed.activeTag.trim() : null,
      examName: typeof parsed.examName === 'string' ? parsed.examName.slice(0, 48) : undefined,
      examDateIso:
        typeof parsed.examDateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.examDateIso)
          ? parsed.examDateIso
          : undefined,
    };
  } catch {
    return { activeTag: null };
  }
}

export function saveRotationFocusState(state: RotationFocusState): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ROTATION_FOCUS_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage errors
  }
}
