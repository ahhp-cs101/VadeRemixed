import React, { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { StudyCard } from '../types/vade';
import { getCardImageBlob } from '../lib/vadeStorage';

interface CardDiagramViewProps {
  card: StudyCard;
  revealedAll?: boolean;
  compact?: boolean;
}

export const CardDiagramView: React.FC<CardDiagramViewProps> = ({
  card,
  revealedAll = false,
  compact = false,
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | undefined>(card.imageDataUrl);
  const [revealedMaskIds, setRevealedMaskIds] = useState<Set<string>>(() => new Set());
  const [rehiddenAfterReveal, setRehiddenAfterReveal] = useState(false);

  // Reset per-mask state when switching to a different card
  useEffect(() => {
    setRevealedMaskIds(new Set());
    setRehiddenAfterReveal(false);
  }, [card.id]);

  // Reset manual re-hide when revealedAll flips back to false
  useEffect(() => {
    if (!revealedAll) {
      setRehiddenAfterReveal(false);
    }
  }, [revealedAll]);

  // Resolve optimized WebP Blob from dedicated IndexedDB `card_images` store
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    if (card.imageBlobId) {
      getCardImageBlob(card.imageBlobId)
        .then((blob) => {
          if (!active) return;
          if (blob) {
            objectUrl = URL.createObjectURL(blob);
            setResolvedUrl(objectUrl);
          } else {
            setResolvedUrl(card.imageDataUrl);
          }
        })
        .catch(() => {
          if (active) setResolvedUrl(card.imageDataUrl);
        });
    } else {
      setResolvedUrl(card.imageDataUrl);
    }

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [card.imageBlobId, card.imageDataUrl]);

  if (!resolvedUrl) return null;

  const masks = card.occlusionMasks ?? [];
  const hasMasks = masks.length > 0;

  if (compact) {
    return (
      <div className="mt-3 relative inline-block rounded-lg overflow-hidden border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black">
        <img
          src={resolvedUrl}
          alt={`Diagram for ${card.topicTitle}`}
          referrerPolicy="no-referrer"
          className="block max-h-40 w-auto object-contain eink-monochrome-media"
        />
        {hasMasks &&
          masks.map((mask, idx) => {
            const isTarget =
              !card.activeOcclusionMaskId || card.activeOcclusionMaskId === mask.id;
            return (
              <span
                key={mask.id}
                style={{
                  left: `${mask.x * 100}%`,
                  top: `${mask.y * 100}%`,
                  width: `${mask.width * 100}%`,
                  height: `${mask.height * 100}%`,
                }}
                className={`absolute rounded-[3px] flex items-center justify-center text-[9px] font-mono-num font-bold text-white eink-dark:text-black ${
                  isTarget
                    ? 'bg-[#D97706]/85 border border-amber-200/80 eink:bg-black eink:border-black eink-dark:bg-white eink-dark:border-white'
                    : 'bg-slate-700/75 border border-slate-400/60 eink:bg-neutral-700 eink:border-black eink-dark:bg-neutral-300 eink-dark:border-white'
                }`}
              >
                {idx + 1}
              </span>
            );
          })}
      </div>
    );
  }

  const toggleMask = (maskId: string) => {
    setRevealedMaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(maskId)) {
        next.delete(maskId);
      } else {
        next.add(maskId);
      }
      return next;
    });
  };

  return (
    <div className="mt-5 space-y-2" data-testid="card-diagram-view">
      <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black flex justify-center p-1.5">
        <div className="relative inline-block max-w-full">
          <img
            src={resolvedUrl}
            alt={`Snipped clinical diagram from ${card.topicTitle}`}
            referrerPolicy="no-referrer"
            className="block max-w-full max-h-80 w-auto h-auto rounded-lg eink-monochrome-media"
          />

          {hasMasks &&
            masks.map((mask, idx) => {
              const isTarget =
                !card.activeOcclusionMaskId || card.activeOcclusionMaskId === mask.id;
              const isIndividuallyRevealed = revealedMaskIds.has(mask.id);
              const isMaskRevealed =
                (revealedAll && !rehiddenAfterReveal) || isIndividuallyRevealed;

              return (
                <button
                  key={mask.id}
                  type="button"
                  data-testid="review-occlusion-mask"
                  data-revealed={isMaskRevealed ? 'true' : 'false'}
                  aria-label={
                    isMaskRevealed
                      ? `Occlusion mask ${idx + 1} revealed. Tap to hide again`
                      : `Tap to reveal occlusion mask ${idx + 1}`
                  }
                  onClick={() => toggleMask(mask.id)}
                  style={{
                    left: `${mask.x * 100}%`,
                    top: `${mask.y * 100}%`,
                    width: `${mask.width * 100}%`,
                    height: `${mask.height * 100}%`,
                  }}
                  className={`absolute rounded-[4px] flex items-center justify-center transition-all duration-150 cursor-pointer ${
                    isMaskRevealed
                      ? isTarget
                        ? 'bg-transparent border-2 border-dashed border-amber-500/80 eink:border-black eink-dark:border-white'
                        : 'bg-transparent border border-dashed border-slate-400/60 eink:border-neutral-600 eink-dark:border-neutral-400'
                      : isTarget
                      ? 'bg-[#D97706] hover:bg-[#B45309] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 border border-amber-200/90 eink:border-black eink-dark:border-white shadow-md'
                      : 'bg-[#334155] hover:bg-[#475569] eink:bg-neutral-700 eink-dark:bg-neutral-300 border border-slate-400/70 eink:border-black eink-dark:border-white shadow-sm'
                  }`}
                >
                  {!isMaskRevealed && (
                    <span className="font-mono-num text-xs font-bold text-white eink-dark:text-black drop-shadow-xs">
                      {idx + 1}
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      </div>

      {hasMasks && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 px-0.5">
          <span>
            Tap any numbered box to peek · {masks.length} occlusion mask
            {masks.length === 1 ? '' : 's'}
          </span>
          {revealedAll && (
            <button
              type="button"
              onClick={() => setRehiddenAfterReveal((v) => !v)}
              className="inline-flex items-center gap-1 font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:underline"
            >
              {rehiddenAfterReveal ? (
                <>
                  <Eye className="w-3 h-3" aria-hidden="true" />
                  <span>Reveal all</span>
                </>
              ) : (
                <>
                  <EyeOff className="w-3 h-3" aria-hidden="true" />
                  <span>Re-hide masks</span>
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
