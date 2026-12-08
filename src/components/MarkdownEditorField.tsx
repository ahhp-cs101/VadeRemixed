import React, { useRef, useState } from 'react';
import { Bold, Code, Eye, List, PenLine, Table2 } from 'lucide-react';
import { MARKDOWN_TABLE_TEMPLATE } from '../lib/clinicalMarkdown';
import {
  MarkdownContent,
  type MarkdownClozeMode,
  type MarkdownContentVariant,
} from './MarkdownContent';

interface MarkdownEditorFieldProps {
  id?: string;
  label?: string;
  ariaLabel?: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  rows?: number;
  compact?: boolean;
  allowClozeInsert?: boolean;
  previewVariant?: MarkdownContentVariant;
  previewClozeMode?: MarkdownClozeMode;
  dataTestId?: string;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

export const MarkdownEditorField: React.FC<MarkdownEditorFieldProps> = ({
  id,
  label,
  ariaLabel,
  value,
  onChange,
  placeholder,
  rows = 4,
  compact = false,
  allowClozeInsert = false,
  previewVariant = 'note',
  previewClozeMode = 'none',
  dataTestId,
  textareaRef: externalRef,
  onKeyDown,
}) => {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const resolvedRef = externalRef ?? internalRef;

  const applySnippet = (transform: (current: string, selStart: number, selEnd: number) => {
    nextValue: string;
    nextCursorStart: number;
    nextCursorEnd: number;
  }) => {
    const el = resolvedRef.current;
    const start = el ? el.selectionStart ?? value.length : value.length;
    const end = el ? el.selectionEnd ?? value.length : value.length;
    const res = transform(value, start, end);
    onChange(res.nextValue);
    window.requestAnimationFrame(() => {
      const target = resolvedRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(res.nextCursorStart, res.nextCursorEnd);
    });
  };

  const wrapSelection = (before: string, after: string, fallbackInner: string) => {
    applySnippet((current, start, end) => {
      const selected = current.slice(start, end);
      const inner = selected || fallbackInner;
      const inserted = `${before}${inner}${after}`;
      return {
        nextValue: current.slice(0, start) + inserted + current.slice(end),
        nextCursorStart: start + before.length,
        nextCursorEnd: start + before.length + inner.length,
      };
    });
  };

  const insertLinePrefix = (prefix: string) => {
    applySnippet((current, start, end) => {
      const selected = current.slice(start, end);
      if (selected.includes('\n')) {
        const prefixed = selected
          .split('\n')
          .map((line) => (line.trim() ? `${prefix}${line}` : line))
          .join('\n');
        return {
          nextValue: current.slice(0, start) + prefixed + current.slice(end),
          nextCursorStart: start,
          nextCursorEnd: start + prefixed.length,
        };
      }
      const needsNewline = start > 0 && current[start - 1] !== '\n';
      const insertion = `${needsNewline ? '\n' : ''}${prefix}`;
      return {
        nextValue: current.slice(0, start) + insertion + current.slice(end),
        nextCursorStart: start + insertion.length,
        nextCursorEnd: start + insertion.length,
      };
    });
  };

  const insertTableTemplate = () => {
    applySnippet((current, start, end) => {
      const prefix =
        start === 0
          ? ''
          : current[start - 1] === '\n'
          ? start >= 2 && current[start - 2] === '\n'
            ? ''
            : '\n'
          : '\n\n';
      const suffix = end < current.length && current[end] !== '\n' ? '\n\n' : '';
      const insertion = `${prefix}${MARKDOWN_TABLE_TEMPLATE}${suffix}`;
      const cursorPos = start + insertion.length;
      return {
        nextValue: current.slice(0, start) + insertion + current.slice(end),
        nextCursorStart: cursorPos,
        nextCursorEnd: cursorPos,
      };
    });
  };

  const insertClozeToken = () => {
    applySnippet((current, start, end) => {
      const selected = current.slice(start, end).trim();
      const inner = selected || 'answer';
      const matches = current.match(/\{\{c(\d+)::/gi) ?? [];
      const nextIndex = matches.length + 1;
      const before = `{{c${nextIndex}::`;
      const after = '}}';
      const inserted = `${before}${inner}${after}`;
      return {
        nextValue: current.slice(0, start) + inserted + current.slice(end),
        nextCursorStart: start + before.length,
        nextCursorEnd: start + before.length + inner.length,
      };
    });
  };

  const toolBtnClass = compact
    ? 'inline-flex items-center gap-1 min-h-[34px] px-2 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 whitespace-nowrap shrink-0'
    : 'inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 whitespace-nowrap shrink-0';

  return (
    <div className="space-y-1.5 min-w-0">
      {(label || true) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {label ? (
            <label
              htmlFor={id}
              className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
            >
              {label}
            </label>
          ) : (
            <span className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
              Markdown &amp; tables supported
            </span>
          )}

          <div
            role="tablist"
            aria-label={label ? `${label} mode` : 'Editor mode'}
            className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#26303B] eink:border-black eink-dark:border-white shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'write'}
              onClick={() => setTab('write')}
              className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-[9px] text-[11px] font-semibold transition-colors whitespace-nowrap ${
                tab === 'write'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              <PenLine className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Write</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'preview'}
              onClick={() => setTab('preview')}
              className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-[9px] text-[11px] font-semibold transition-colors whitespace-nowrap ${
                tab === 'preview'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              <Eye className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Preview</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'write' ? (
        <div className="rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black overflow-hidden">
          <div className="flex items-center gap-0.5 px-2 py-1 border-b border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white bg-slate-50/75 dark:bg-[#14191F] eink:bg-white eink-dark:bg-black overflow-x-auto vade-no-scrollbar">
            <button
              type="button"
              onClick={() => wrapSelection('**', '**', 'key term')}
              title="Bold (**text**)"
              aria-label="Insert bold formatting"
              className={toolBtnClass}
            >
              <Bold className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Bold</span>
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix('- ')}
              title="Bullet list (- item)"
              aria-label="Insert bullet list item"
              className={toolBtnClass}
            >
              <List className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>List</span>
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('`', '`', 'code')}
              title="Inline code (`code`)"
              aria-label="Insert inline code"
              className={toolBtnClass}
            >
              <Code className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Code</span>
            </button>
            <button
              type="button"
              data-testid={dataTestId ? `${dataTestId}-insert-table` : undefined}
              onClick={insertTableTemplate}
              title="Insert Markdown table"
              aria-label="Insert Markdown table"
              className={toolBtnClass}
            >
              <Table2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Table</span>
            </button>
            {allowClozeInsert && (
              <button
                type="button"
                onClick={insertClozeToken}
                title="Insert cloze blank ({{c1::answer}})"
                aria-label="Insert cloze blank"
                className={toolBtnClass}
              >
                <span className="font-mono-num font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                  {'{{c}}'}
                </span>
                <span>Cloze</span>
              </button>
            )}
          </div>

          <textarea
            ref={resolvedRef}
            id={id}
            rows={rows}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label={ariaLabel ?? label}
            data-testid={dataTestId}
            className={`w-full bg-transparent px-3 py-2.5 ${
              compact ? 'text-xs' : 'text-sm'
            } text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden font-sans leading-relaxed`}
          />
        </div>
      ) : (
        <div className="min-h-[92px] rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black px-3.5 py-3">
          {value.trim() ? (
            <MarkdownContent
              text={value}
              variant={previewVariant}
              clozeMode={previewClozeMode}
            />
          ) : (
            <p className="text-xs italic text-slate-400 dark:text-slate-500 eink:text-neutral-600 eink-dark:text-neutral-400">
              Nothing to preview yet. Switch to Write to add Markdown or tables.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
