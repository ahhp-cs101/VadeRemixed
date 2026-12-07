import React from 'react';

const PULSE_CLASS = 'motion-safe:animate-pulse eink:animate-none eink-dark:animate-none';

export const WorkspaceBootstrapSkeleton: React.FC = () => (
  <div
    role="status"
    aria-label="Loading workspace"
    className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6"
  >
    {/* Hero Header Placeholder */}
    <div className="space-y-2.5">
      <div
        className={`h-7 w-48 rounded-xl bg-slate-200/80 dark:bg-[#1A2129] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
      />
      <div
        className={`h-4 w-72 max-w-full rounded-lg bg-slate-200/60 dark:bg-[#161C23] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
      />
    </div>

    {/* Primary Reading Anchor Card Skeleton */}
    <div className="rounded-2xl border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-5 sm:p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2 flex-1">
          <div
            className={`h-3.5 w-28 rounded bg-slate-200/70 dark:bg-[#1D252F] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
          />
          <div
            className={`h-6 w-3/4 max-w-md rounded-lg bg-slate-200/90 dark:bg-[#212A35] eink:bg-neutral-300 eink-dark:bg-neutral-700 ${PULSE_CLASS}`}
          />
        </div>
        <div
          className={`h-11 w-28 rounded-xl bg-[#1E4D45]/15 dark:bg-[#4DA897]/20 eink:bg-neutral-200 eink-dark:bg-neutral-800 shrink-0 ${PULSE_CLASS}`}
        />
      </div>
      <div className="h-px bg-slate-100 dark:bg-[#1E252D] eink:bg-black eink-dark:bg-white" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-xl border border-slate-100 dark:border-[#1E252D] eink:border eink:border-black eink-dark:border eink-dark:border-white p-3.5 space-y-2"
          >
            <div
              className={`h-4 w-4/5 rounded bg-slate-200/80 dark:bg-[#1D252F] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
            />
            <div
              className={`h-3 w-1/2 rounded bg-slate-200/60 dark:bg-[#181F28] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
            />
          </div>
        ))}
      </div>
    </div>

    <span className="sr-only">Opening your medical library…</span>
  </div>
);

export const TabPanelSkeleton: React.FC<{ label?: string }> = ({ label = 'Loading view…' }) => (
  <div
    role="status"
    aria-label={label}
    className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 space-y-4"
  >
    <div className="flex items-center justify-between gap-3">
      <div
        className={`h-6 w-40 rounded-xl bg-slate-200/80 dark:bg-[#1A2129] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
      />
      <div
        className={`h-10 w-32 rounded-xl bg-slate-200/70 dark:bg-[#1A2129] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
      />
    </div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-2xl border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-5 space-y-3"
        >
          <div
            className={`h-5 w-3/4 rounded-lg bg-slate-200/80 dark:bg-[#1E2630] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
          />
          <div
            className={`h-3.5 w-1/2 rounded bg-slate-200/60 dark:bg-[#181F28] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
          />
          <div
            className={`h-9 w-full rounded-xl bg-slate-100 dark:bg-[#181F28] eink:bg-neutral-100 eink-dark:bg-neutral-900 ${PULSE_CLASS}`}
          />
        </div>
      ))}
    </div>
    <span className="sr-only">{label}</span>
  </div>
);

export const ReaderViewportSkeleton: React.FC = () => (
  <div
    role="status"
    aria-label="Opening PDF reader"
    className="fixed inset-0 z-40 flex flex-col bg-[#F1F3F6] dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black"
  >
    <div className="pt-safe border-b border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white bg-white/95 dark:bg-[#0E1217]/95 eink:bg-white eink-dark:bg-black">
      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <div
          className={`h-9 w-24 rounded-xl bg-slate-200/80 dark:bg-[#1D252F] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
        />
        <div
          className={`h-5 w-48 max-w-[45vw] rounded-lg bg-slate-200/70 dark:bg-[#1D252F] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
        />
        <div
          className={`h-9 w-20 rounded-xl bg-slate-200/80 dark:bg-[#1D252F] eink:bg-neutral-200 eink-dark:bg-neutral-800 ${PULSE_CLASS}`}
        />
      </div>
    </div>
    <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
      <div
        className={`w-full max-w-2xl h-[70dvh] rounded-2xl border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black shadow-sm flex items-center justify-center ${PULSE_CLASS}`}
      >
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
          Preparing reader workspace…
        </span>
      </div>
    </div>
  </div>
);

export const ModalLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-label="Opening dialog"
    className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
  >
    <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-5 flex items-center justify-center gap-3 text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white shadow-xl">
      <span className="h-4 w-4 rounded-full border-2 border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white border-t-transparent animate-spin" />
      <span>Loading panel…</span>
    </div>
  </div>
);
