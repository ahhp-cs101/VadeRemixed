import React, { useMemo } from 'react';
import {
  parseClinicalMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
  type TableAlignment,
} from '../lib/clinicalMarkdown';

export type MarkdownContentVariant = 'note' | 'card-front' | 'card-back' | 'compact';
export type MarkdownClozeMode = 'none' | 'masked' | 'revealed';

interface MarkdownContentProps {
  text: string;
  variant?: MarkdownContentVariant;
  clozeMode?: MarkdownClozeMode;
  includeClozeTestIds?: boolean;
  className?: string;
  'data-testid'?: string;
}

function alignmentClass(alignment: TableAlignment): string {
  if (alignment === 'center') return 'text-center';
  if (alignment === 'right') return 'text-right';
  return 'text-left';
}

function renderInlines(
  inlines: ReadonlyArray<MarkdownInline>,
  clozeMode: MarkdownClozeMode,
  includeClozeTestIds: boolean,
  keyPrefix: string
): React.ReactNode {
  return inlines.map((node, idx) => {
    const key = `${keyPrefix}_${idx}`;
    switch (node.kind) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'strong':
        return (
          <strong
            key={key}
            className="font-semibold text-[#14191F] dark:text-[#F8FAFC] eink:text-black eink-dark:text-white"
          >
            {renderInlines(node.children, clozeMode, includeClozeTestIds, key)}
          </strong>
        );
      case 'em':
        return (
          <em key={key} className="italic">
            {renderInlines(node.children, clozeMode, includeClozeTestIds, key)}
          </em>
        );
      case 'strike':
        return (
          <del key={key} className="line-through opacity-75">
            {renderInlines(node.children, clozeMode, includeClozeTestIds, key)}
          </del>
        );
      case 'highlight':
        return (
          <mark
            key={key}
            className="rounded-xs px-1 py-0.5 bg-amber-200/70 dark:bg-amber-400/25 eink:bg-neutral-200 eink-dark:bg-neutral-700 text-[#14191F] dark:text-amber-100 eink:text-black eink-dark:text-white"
          >
            {renderInlines(node.children, clozeMode, includeClozeTestIds, key)}
          </mark>
        );
      case 'code':
        return (
          <code
            key={key}
            className="rounded-md px-1.5 py-0.5 text-[0.88em] font-mono-num bg-slate-100 dark:bg-[#1C242E] eink:bg-neutral-100 eink-dark:bg-neutral-900 border border-slate-200/70 dark:border-[#2A333E] eink:border-black/40 eink-dark:border-white/40 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
          >
            {node.code}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-[#1E4D45]/50 dark:decoration-[#4DA897]/60 eink:decoration-black eink-dark:decoration-white underline-offset-2 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:opacity-80 break-words"
          >
            {renderInlines(node.label, clozeMode, includeClozeTestIds, key)}
          </a>
        );
      case 'cloze': {
        if (clozeMode === 'none') {
          return (
            <React.Fragment key={key}>
              {renderInlines(node.children, clozeMode, includeClozeTestIds, key)}
            </React.Fragment>
          );
        }
        const revealed = clozeMode === 'revealed';
        return (
          <span
            key={key}
            data-testid={
              includeClozeTestIds
                ? revealed
                  ? 'cloze-revealed-blank'
                  : 'cloze-hidden-blank'
                : undefined
            }
            className={`inline-block mx-0.5 px-2 py-0.5 rounded-lg font-mono-num text-[0.88em] font-semibold align-baseline ${
              revealed
                ? 'bg-[#1E4D45]/15 dark:bg-[#4DA897]/25 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black'
                : 'bg-slate-200/80 dark:bg-[#232C37] eink:bg-neutral-200 eink-dark:bg-neutral-800 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
            }`}
          >
            {revealed
              ? renderInlines(node.children, 'none', false, key)
              : node.hint
              ? `[ ${node.hint} ]`
              : '[ … ]'}
          </span>
        );
      }
    }
  });
}

function headingClassForVariant(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  variant: MarkdownContentVariant
): string {
  const isCompact = variant === 'compact' || variant === 'note';
  if (isCompact) {
    switch (level) {
      case 1:
        return 'font-display text-base sm:text-lg font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
      case 2:
        return 'font-display text-sm sm:text-base font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
      default:
        return 'text-xs sm:text-sm font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    }
  }
  switch (level) {
    case 1:
      return 'font-display text-xl sm:text-2xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    case 2:
      return 'font-display text-lg sm:text-xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    case 3:
      return 'text-base font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    default:
      return 'text-sm font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
  }
}

function renderBlock(
  block: MarkdownBlock,
  options: {
    variant: MarkdownContentVariant;
    clozeMode: MarkdownClozeMode;
    includeClozeTestIds: boolean;
    isSingleSimpleFrontParagraph: boolean;
    keyPrefix: string;
  }
): React.ReactNode {
  const { variant, clozeMode, includeClozeTestIds, isSingleSimpleFrontParagraph, keyPrefix } = options;

  switch (block.kind) {
    case 'heading': {
      const cls = headingClassForVariant(block.level, variant);
      const children = renderInlines(block.inlines, clozeMode, includeClozeTestIds, keyPrefix);
      switch (block.level) {
        case 1:
          return <h1 key={keyPrefix} className={cls}>{children}</h1>;
        case 2:
          return <h2 key={keyPrefix} className={cls}>{children}</h2>;
        case 3:
          return <h3 key={keyPrefix} className={cls}>{children}</h3>;
        case 4:
          return <h4 key={keyPrefix} className={cls}>{children}</h4>;
        case 5:
          return <h5 key={keyPrefix} className={cls}>{children}</h5>;
        case 6:
          return <h6 key={keyPrefix} className={cls}>{children}</h6>;
      }
    }

    case 'paragraph': {
      const paragraphCls =
        isSingleSimpleFrontParagraph && variant === 'card-front'
          ? 'font-display text-xl sm:text-2xl leading-snug text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words'
          : variant === 'card-front'
          ? 'text-[15px] sm:text-base leading-relaxed text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words'
          : variant === 'compact'
          ? 'text-xs sm:text-[13px] leading-relaxed break-words'
          : variant === 'note'
          ? 'text-xs sm:text-[13.5px] leading-relaxed break-words'
          : 'text-[15px] leading-relaxed break-words';

      return (
        <p key={keyPrefix} className={paragraphCls}>
          {block.lines.map((line, lIdx) => (
            <React.Fragment key={`${keyPrefix}_l_${lIdx}`}>
              {lIdx > 0 && <br />}
              {renderInlines(line, clozeMode, includeClozeTestIds, `${keyPrefix}_l_${lIdx}`)}
            </React.Fragment>
          ))}
        </p>
      );
    }

    case 'table': {
      const compactCell = variant === 'compact';
      const cellPad = compactCell ? 'px-2.5 py-1.5' : 'px-3 py-2';
      const tableText = compactCell ? 'text-xs' : 'text-xs sm:text-[13px]';
      return (
        <div
          key={keyPrefix}
          className="w-full max-w-full overflow-x-auto rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black"
        >
          <table className={`w-full border-collapse font-sans ${tableText} tabular-nums`}>
            <thead>
              <tr className="bg-slate-50/90 dark:bg-[#192029] eink:bg-neutral-100 eink-dark:bg-neutral-900 border-b border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white">
                {block.headers.map((headerInlines, cIdx) => (
                  <th
                    key={`${keyPrefix}_th_${cIdx}`}
                    scope="col"
                    className={`${cellPad} ${alignmentClass(block.alignments[cIdx] ?? null)} font-semibold text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white align-top border-r last:border-r-0 border-slate-200/70 dark:border-[#232B35] eink:border-black/25 eink-dark:border-white/25`}
                  >
                    {renderInlines(
                      headerInlines,
                      clozeMode,
                      includeClozeTestIds,
                      `${keyPrefix}_th_${cIdx}`
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-[#232B35] eink:divide-black/40 eink-dark:divide-white/40">
              {block.rows.map((row, rIdx) => (
                <tr
                  key={`${keyPrefix}_tr_${rIdx}`}
                  className={
                    rIdx % 2 === 1
                      ? 'bg-slate-50/45 dark:bg-[#151B23] eink:bg-white eink-dark:bg-black'
                      : 'bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black'
                  }
                >
                  {row.map((cellInlines, cIdx) => (
                    <td
                      key={`${keyPrefix}_td_${rIdx}_${cIdx}`}
                      className={`${cellPad} ${alignmentClass(block.alignments[cIdx] ?? null)} text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white align-top border-r last:border-r-0 border-slate-200/60 dark:border-[#232B35]/70 eink:border-black/20 eink-dark:border-white/20 break-words`}
                    >
                      {cellInlines.length > 0 ? (
                        renderInlines(
                          cellInlines,
                          clozeMode,
                          includeClozeTestIds,
                          `${keyPrefix}_td_${rIdx}_${cIdx}`
                        )
                      ) : (
                        <span className="opacity-35" aria-hidden="true">
                          —
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      const hasTaskItems = block.items.some((item) => item.checked !== null);
      const textSize =
        variant === 'compact'
          ? 'text-xs sm:text-[13px]'
          : variant === 'note'
          ? 'text-xs sm:text-[13.5px]'
          : 'text-[15px]';

      return (
        <ListTag
          key={keyPrefix}
          start={block.ordered && block.start !== 1 ? block.start : undefined}
          className={`${textSize} leading-relaxed space-y-1 ${
            hasTaskItems
              ? 'list-none pl-0'
              : block.ordered
              ? 'list-decimal pl-5'
              : 'list-disc pl-5'
          }`}
        >
          {block.items.map((item, idx) => (
            <li key={`${keyPrefix}_li_${idx}`} className="break-words">
              <div className={item.checked !== null ? 'flex items-start gap-2' : undefined}>
                {item.checked !== null && (
                  <span
                    aria-label={item.checked ? 'Completed item' : 'Incomplete item'}
                    className={`mt-1 inline-flex items-center justify-center w-3.5 h-3.5 rounded-[4px] border text-[10px] font-bold shrink-0 ${
                      item.checked
                        ? 'bg-[#1E4D45] border-[#1E4D45] dark:bg-[#4DA897] dark:border-[#4DA897] eink:bg-black eink:border-black eink-dark:bg-white eink-dark:border-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                        : 'border-slate-300 dark:border-slate-600 eink:border-black eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black'
                    }`}
                  >
                    {item.checked ? '✓' : ''}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  {renderInlines(
                    item.inlines,
                    clozeMode,
                    includeClozeTestIds,
                    `${keyPrefix}_li_${idx}`
                  )}
                </span>
              </div>
              {item.children.length > 0 && (
                <div className="mt-1 space-y-1 pl-2">
                  {item.children.map((childBlock, cIdx) =>
                    renderBlock(childBlock, {
                      variant,
                      clozeMode,
                      includeClozeTestIds,
                      isSingleSimpleFrontParagraph: false,
                      keyPrefix: `${keyPrefix}_li_${idx}_c_${cIdx}`,
                    })
                  )}
                </div>
              )}
            </li>
          ))}
        </ListTag>
      );
    }

    case 'blockquote':
      return (
        <blockquote
          key={keyPrefix}
          className="rounded-xl border border-slate-200/85 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-neutral-50 eink-dark:bg-neutral-950 px-3 py-2 space-y-1.5 text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200"
        >
          {block.blocks.map((inner, bIdx) =>
            renderBlock(inner, {
              variant: variant === 'card-front' ? 'card-back' : variant,
              clozeMode,
              includeClozeTestIds,
              isSingleSimpleFrontParagraph: false,
              keyPrefix: `${keyPrefix}_bq_${bIdx}`,
            })
          )}
        </blockquote>
      );

    case 'code':
      return (
        <pre
          key={keyPrefix}
          className="w-full max-w-full overflow-x-auto rounded-xl border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-neutral-50 eink-dark:bg-neutral-950 px-3 py-2.5 text-xs font-mono-num leading-relaxed text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white"
        >
          <code>{block.code}</code>
        </pre>
      );

    case 'hr':
      return (
        <hr
          key={keyPrefix}
          className="border-0 border-t border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white my-2"
        />
      );
  }
}

export const MarkdownContent: React.FC<MarkdownContentProps> = React.memo(
  ({
    text,
    variant = 'note',
    clozeMode = 'none',
    includeClozeTestIds = false,
    className = '',
    'data-testid': testId,
  }) => {
    const blocks = useMemo(() => parseClinicalMarkdown(text), [text]);

    if (blocks.length === 0) return null;

    const isSingleSimpleFrontParagraph =
      variant === 'card-front' &&
      blocks.length === 1 &&
      blocks[0].kind === 'paragraph' &&
      blocks[0].lines.length <= 2;

    const baseTextTone =
      variant === 'card-front'
        ? 'text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white'
        : variant === 'note'
        ? 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white'
        : 'text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white';

    const blockSpacing = variant === 'compact' ? 'space-y-1.5' : 'space-y-2.5';

    return (
      <div
        data-testid={testId}
        className={`min-w-0 ${blockSpacing} ${baseTextTone} ${className}`}
      >
        {blocks.map((block, idx) =>
          renderBlock(block, {
            variant,
            clozeMode,
            includeClozeTestIds,
            isSingleSimpleFrontParagraph,
            keyPrefix: `md_${idx}`,
          })
        )}
      </div>
    );
  }
);

MarkdownContent.displayName = 'MarkdownContent';
