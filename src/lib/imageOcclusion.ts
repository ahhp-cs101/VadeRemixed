import type { ImageOcclusionMask, StudyCard } from '../types/vade';

export type OcclusionCardMode = 'all_in_one' | 'one_per_mask';

const MIN_MASK_FRACTION = 0.025;

/**
 * Converts a drag rectangle in container pixel coordinates into a clamped normalized
 * 0..1 ImageOcclusionMask. Returns null if the drag is too tiny to be intentional.
 */
export function normalizeOcclusionRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  containerWidth: number,
  containerHeight: number,
  id?: string
): ImageOcclusionMask | null {
  if (containerWidth <= 0 || containerHeight <= 0) return null;

  const left = Math.max(0, Math.min(x1, x2));
  const right = Math.min(containerWidth, Math.max(x1, x2));
  const top = Math.max(0, Math.min(y1, y2));
  const bottom = Math.min(containerHeight, Math.max(y1, y2));

  const normX = left / containerWidth;
  const normY = top / containerHeight;
  const normW = (right - left) / containerWidth;
  const normH = (bottom - top) / containerHeight;

  if (normW < MIN_MASK_FRACTION || normH < MIN_MASK_FRACTION) {
    return null;
  }

  return {
    id: id ?? `occ_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    x: Number(normX.toFixed(4)),
    y: Number(normY.toFixed(4)),
    width: Number(normW.toFixed(4)),
    height: Number(normH.toFixed(4)),
  };
}

export type NewStudyCardDraft = Omit<
  StudyCard,
  'id' | 'createdAt' | 'stabilityDays' | 'difficulty' | 'reps' | 'lapses' | 'dueAt'
>;

/**
 * Builds one or more StudyCard drafts from a cropped diagram + occlusion masks:
 * - `all_in_one`: 1 interactive card containing all masks (tap individual boxes or Show Answer).
 * - `one_per_mask`: Anki-style Image Occlusion generating 1 card per mask with that mask highlighted as target.
 */
export function buildOcclusionStudyCards(params: {
  baseDraft: NewStudyCardDraft;
  masks: ImageOcclusionMask[];
  mode: OcclusionCardMode;
}): NewStudyCardDraft[] {
  const { baseDraft, masks, mode } = params;

  if (masks.length === 0) {
    return [
      {
        ...baseDraft,
        occlusionMasks: undefined,
        activeOcclusionMaskId: undefined,
      },
    ];
  }

  if (mode === 'all_in_one' || masks.length === 1) {
    const cleanedFront = baseDraft.front.trim();
    const cleanedBack =
      baseDraft.back.trim() ||
      `Tap the ${masks.length} occluded label${masks.length === 1 ? '' : 's'} on the diagram to verify your recall.`;
    return [
      {
        ...baseDraft,
        front: cleanedFront,
        back: cleanedBack,
        occlusionMasks: masks.map((m) => ({ ...m })),
        activeOcclusionMaskId: masks.length === 1 ? masks[0].id : undefined,
      },
    ];
  }

  // Anki-style 1 card per occlusion mask sharing the exact same WebP imageBlobId
  return masks.map((mask, index) => {
    const labelHint = mask.label?.trim();
    const maskNumber = index + 1;
    const front = `${baseDraft.front.trim()} [Mask #${maskNumber} of ${masks.length}]`;
    const back = labelHint
      ? `Mask #${maskNumber}: ${labelHint}${baseDraft.back.trim() ? `\n\n${baseDraft.back.trim()}` : ''}`
      : baseDraft.back.trim() || `Reveal Mask #${maskNumber} on the clinical diagram.`;

    return {
      ...baseDraft,
      front,
      back,
      occlusionMasks: masks.map((m) => ({ ...m })),
      activeOcclusionMaskId: mask.id,
    };
  });
}
