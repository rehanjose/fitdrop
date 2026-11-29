import React from 'react';
import { X, Play, Trash2, Layers } from 'lucide-react';

export default function QueueBar({
  queueTees = [],
  customQueuedCount = 0,
  maxCustom = 4,
  onRemoveFromQueue,
  onClearQueue,
  onLaunchQueue,
  compact = false,
}) {
  if (queueTees.length === 0) return null;

  return (
    <div
      className={`${
        compact
          ? 'w-full'
          : 'fixed bottom-4 left-1/2 z-30 -translate-x-1/2 max-w-[92vw]'
      }`}
    >
      <div className="flex items-center gap-3.5 rounded-2xl border border-[#26262A] bg-[#161618]/95 px-4 py-2.5 shadow-[0_12px_40px_rgba(0,0,0,0.75)] backdrop-blur-md">
        {/* Queue Label */}
        <div className="flex shrink-0 flex-col pr-1 border-r border-[#26262A]">
          <div className="flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-[#CCFF00]" />
            <span className="font-mono-hud text-[10px] font-semibold uppercase tracking-[0.14em] text-[#F5F5F7]">
              TRY-ON QUEUE
            </span>
          </div>
          <span className="font-mono-hud text-[9px] uppercase tracking-wider text-[#8E8E93] mt-0.5">
            {queueTees.length} READY
            {customQueuedCount > 0 ? ` • ${customQueuedCount}/${maxCustom} CUSTOM` : ''}
          </span>
        </div>

        {/* Queued Thumbnails */}
        <div className="flex items-center gap-2 overflow-x-auto py-0.5 max-w-[460px]">
          {queueTees.map((tee, idx) => (
            <div
              key={tee.id}
              className="group relative flex h-12 w-11 shrink-0 items-center justify-center rounded-xl border border-[#26262A] bg-[#0B0B0C] p-1 hover:border-[#CCFF00]/60 transition-colors"
              title={`${idx + 1}. ${tee.name}`}
            >
              <img
                src={tee.frontUrl}
                alt={tee.name}
                className="h-full w-full object-contain"
              />
              {!tee.isDemo && (
                <span className="absolute bottom-0.5 left-0.5 rounded bg-[#CCFF00]/90 px-1 font-mono-hud text-[7px] font-bold uppercase text-[#0B0B0C]">
                  360
                </span>
              )}
              <button
                type="button"
                onClick={() => onRemoveFromQueue(tee.id)}
                className="absolute -right-1.5 -top-1.5 flex h-4.5 w-4.5 items-center justify-center rounded-full border border-[#26262A] bg-[#161618] text-[#8E8E93] hover:border-red-400 hover:bg-red-500 hover:text-white transition-colors cursor-pointer"
                title={`Remove ${tee.name}`}
                aria-label={`Remove ${tee.name} from queue`}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-2 pl-1 border-l border-[#26262A]">
          <button
            type="button"
            onClick={onClearQueue}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#26262A] bg-[#0B0B0C] text-[#8E8E93] hover:border-red-400/50 hover:text-red-400 transition-colors cursor-pointer"
            title="Clear queue"
            aria-label="Clear queue"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onLaunchQueue}
            className="flex items-center gap-2 rounded-xl bg-[#CCFF00] px-4 py-2.5 font-display text-xs font-bold text-[#0B0B0C] shadow-[0_0_24px_rgba(204,255,0,0.28)] hover:bg-[#d8ff33] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Try Queue Live ({queueTees.length})
          </button>
        </div>
      </div>
    </div>
  );
}
