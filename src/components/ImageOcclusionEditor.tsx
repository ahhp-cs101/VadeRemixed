import React, { useRef, useState } from 'react';
import { EyeOff, Layers, Trash2, X } from 'lucide-react';
import type { ImageOcclusionMask } from '../types/vade';
import {
  normalizeOcclusionRect,
  type OcclusionCardMode,
} from '../lib/imageOcclusion';

interface ImageOcclusionEditorProps {
  imageUrl: string;
  imageSizeBytes?: number;
  imageMimeType?: string;
  masks: ImageOcclusionMask[];
  onChangeMasks: (masks: ImageOcclusionMask[]) => void;
  cardMode: OcclusionCardMode;
  onChangeCardMode: (mode: OcclusionCardMode) => void;
}

export const ImageOcclusionEditor: React.FC<ImageOcclusionEditorProps> = ({
  imageUrl,
  imageSizeBytes,
  imageMimeType,
  masks,
  onChangeMasks,
  cardMode,
  onChangeCardMode,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const [draftRect, setDraftRect] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);

  const getRelativePoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0, width: 0, height: 0 };
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
      width: rect.width,
      height: rect.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-ended pointer id
    }
    const pt = getRelativePoint(e);
    originRef.current = { x: pt.x, y: pt.y };
    setDraftRect({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!originRef.current) return;
    const pt = getRelativePoint(e);
    setDraftRect({
      x1: originRef.current.x,
      y1: originRef.current.y,
      x2: pt.x,
      y2: pt.y,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!originRef.current || !draftRect) {
      originRef.current = null;
      setDraftRect(null);
      return;
    }
    const pt = getRelativePoint(e);
    const mask = normalizeOcclusionRect(
      originRef.current.x,
      originRef.current.y,
      pt.x,
      pt.y,
      pt.width,
      pt.height
    );
    originRef.current = null;
    setDraftRect(null);

    if (mask) {
      onChangeMasks([...masks, mask]);
    }
  };

  const formatLabel = imageMimeType === 'image/webp' ? 'WebP' : 'PNG';
  const sizeKb =
    typeof imageSizeBytes === 'number' && imageSizeBytes > 0
      ? `${Math.max(1, Math.round(imageSizeBytes / 1024))} KB`
      : null;

  return (
    <div className="space-y-2.5" data-testid="image-occlusion-editor">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
          <EyeOff
            className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
          <span>Drag over labels to occlude</span>
        </span>
        <div className="flex items-center gap-2.5">
          {sizeKb && (
            <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
              {formatLabel} · {sizeKb}
            </span>
          )}
          {masks.length > 0 && (
            <button
              type="button"
              onClick={() => onChangeMasks([])}
              className="inline-flex items-center gap-1 min-h-[40px] px-2 text-[11px] font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white hover:underline"
            >
              <Trash2 className="w-3 h-3" aria-hidden="true" />
              <span>Clear ({masks.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* Interactive image stage */}
      <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-100 dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black flex justify-center p-1">
        <div
          ref={stageRef}
          data-testid="occlusion-draw-stage"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            originRef.current = null;
            setDraftRect(null);
          }}
          className="relative inline-block max-w-full select-none touch-none cursor-crosshair"
        >
          <img
            src={imageUrl}
            alt="Snipped clinical diagram for occlusion masking"
            draggable={false}
            referrerPolicy="no-referrer"
            className="block max-w-full max-h-56 w-auto h-auto rounded-lg pointer-events-none"
          />

          {/* Placed occlusion masks */}
          {masks.map((mask, idx) => (
            <div
              key={mask.id}
              data-testid="occlusion-editor-mask"
              style={{
                left: `${mask.x * 100}%`,
                top: `${mask.y * 100}%`,
                width: `${mask.width * 100}%`,
                height: `${mask.height * 100}%`,
              }}
              className="absolute rounded-lg bg-[#D97706]/92 border border-amber-200/90 eink:bg-black eink:border-white eink-dark:bg-white eink-dark:border-black shadow-xs flex items-center justify-center group"
            >
              <span className="font-mono-num text-[11px] font-bold text-white eink:text-white eink-dark:text-black drop-shadow-xs select-none">
                {idx + 1}
              </span>
              <button
                type="button"
                aria-label={`Remove occlusion mask ${idx + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onChangeMasks(masks.filter((m) => m.id !== mask.id));
                }}
                className="absolute -top-2 -right-2 w-5 h-5 after:content-[''] after:absolute after:-inset-2 rounded-full bg-[#14191F] eink:bg-white eink-dark:bg-black text-white eink:text-black eink-dark:text-white border border-white/25 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white flex items-center justify-center shadow-sm hover:bg-rose-600 eink:hover:bg-neutral-200 eink-dark:hover:bg-neutral-800 transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}

          {/* Live drag preview */}
          {draftRect && (
            <div
              style={{
                left: `${Math.min(draftRect.x1, draftRect.x2)}px`,
                top: `${Math.min(draftRect.y1, draftRect.y2)}px`,
                width: `${Math.abs(draftRect.x2 - draftRect.x1)}px`,
                height: `${Math.abs(draftRect.y2 - draftRect.y1)}px`,
              }}
              className="absolute rounded-lg border-2 border-dashed border-amber-400 bg-amber-500/35 eink:border-black eink:bg-black/20 eink-dark:border-white eink-dark:bg-white/25 pointer-events-none"
            />
          )}
        </div>
      </div>

      {/* Mode toggle when multiple occlusion boxes are placed */}
      {masks.length >= 2 && (
        <div
          className="grid grid-cols-2 gap-2"
          role="radiogroup"
          aria-label="Image occlusion card generation mode"
        >
          <button
            type="button"
            role="radio"
            aria-checked={cardMode === 'all_in_one'}
            onClick={() => onChangeCardMode('all_in_one')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
              cardMode === 'all_in_one'
                ? 'border-[#1E4D45] bg-[#1E4D45]/8 dark:border-[#4DA897] dark:bg-[#4DA897]/15 eink:border-2 eink:border-black eink:bg-black eink-dark:border-2 eink-dark:border-white eink-dark:bg-white'
                : 'border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink:bg-white eink-dark:border-[1.5px] eink-dark:border-white eink-dark:bg-black'
            }`}
          >
            <p
              className={`text-xs font-semibold ${
                cardMode === 'all_in_one'
                  ? 'text-slate-900 dark:text-slate-100 eink:text-white eink-dark:text-black'
                  : 'text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white'
              }`}
            >
              1 Interactive Card
            </p>
            <p
              className={`text-[11px] ${
                cardMode === 'all_in_one'
                  ? 'text-slate-500 dark:text-slate-400 eink:text-neutral-200 eink-dark:text-neutral-700'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
              }`}
            >
              Tap each of the {masks.length} boxes to reveal
            </p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={cardMode === 'one_per_mask'}
            onClick={() => onChangeCardMode('one_per_mask')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
              cardMode === 'one_per_mask'
                ? 'border-[#1E4D45] bg-[#1E4D45]/8 dark:border-[#4DA897] dark:bg-[#4DA897]/15 eink:border-2 eink:border-black eink:bg-black eink-dark:border-2 eink-dark:border-white eink-dark:bg-white'
                : 'border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink:bg-white eink-dark:border-[1.5px] eink-dark:border-white eink-dark:bg-black'
            }`}
          >
            <p
              className={`inline-flex items-center gap-1 text-xs font-semibold ${
                cardMode === 'one_per_mask'
                  ? 'text-slate-900 dark:text-slate-100 eink:text-white eink-dark:text-black'
                  : 'text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white'
              }`}
            >
              <Layers
                className={`w-3 h-3 ${
                  cardMode === 'one_per_mask'
                    ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-white eink-dark:text-black'
                    : 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white'
                }`}
                aria-hidden="true"
              />
              <span>{masks.length} Cards (1 per Mask)</span>
            </p>
            <p
              className={`text-[11px] ${
                cardMode === 'one_per_mask'
                  ? 'text-slate-500 dark:text-slate-400 eink:text-neutral-200 eink-dark:text-neutral-700'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
              }`}
            >
              Anki-style individual FSRS scheduling
            </p>
          </button>
        </div>
      )}
    </div>
  );
};
