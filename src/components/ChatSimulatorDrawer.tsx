import React, { useEffect, useRef } from 'react';
import { MessageSquare, Sparkles, X, Zap } from 'lucide-react';
import { ChatMessage } from '../types/game';

interface ChatSimulatorDrawerProps {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  autoChatEnabled: boolean;
  onToggleAutoChat: () => void;
  onTriggerBurst: () => void;
  compact?: boolean;
}

export const ChatSimulatorDrawer: React.FC<ChatSimulatorDrawerProps> = ({
  open,
  onClose,
  messages,
  autoChatEnabled,
  onToggleAutoChat,
  onTriggerBurst,
  compact = false,
}) => {
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, open]);

  if (!open) return null;

  return (
    <aside
      aria-label="Simulated live chat panel"
      className={`animate-hud-pop absolute z-30 flex flex-col bg-white/95 border border-slate-200/90 shadow-[0_14px_38px_-12px_rgba(15,23,42,0.22)] rounded-2xl overflow-hidden ${
        compact
          ? 'right-3 left-3 top-[68px] max-h-[42%]'
          : 'right-4 top-[72px] bottom-[124px] w-[312px]'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 bg-slate-50/80">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="w-4 h-4 text-indigo-600 shrink-0" />
          <h2 className="font-display text-sm font-bold text-slate-900 truncate">
            Live Chat Simulator
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer"
          aria-label="Close chat simulator"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Controls Strip */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-100 bg-white">
        <button
          type="button"
          onClick={onToggleAutoChat}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            autoChatEnabled
              ? 'bg-teal-600 text-white hover:bg-teal-700'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          {autoChatEnabled ? 'Auto-Chat On' : 'Auto-Chat Off'}
        </button>

        <button
          type="button"
          onClick={onTriggerBurst}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Zap className="w-3.5 h-3.5" />
          Trigger Chat Burst
        </button>
      </div>

      {/* Live Feed */}
      <div className="flex-1 overflow-y-auto thin-scroll px-3.5 py-3 space-y-2 text-[13px]">
        {messages.length === 0 ? (
          <div className="py-10 text-center text-slate-500 text-xs leading-relaxed">
            Simulated viewers will submit answers during each round. Click{' '}
            <span className="font-semibold text-slate-700">
              Trigger Chat Burst
            </span>{' '}
            to watch the city snap together right away.
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.status === 'system') {
              return (
                <div
                  key={msg.id}
                  className="py-1 text-[11px] font-medium text-slate-500 border-y border-slate-100 text-center"
                >
                  {msg.text}
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                className="flex items-start justify-between gap-2 leading-snug"
              >
                <div className="min-w-0 break-words">
                  <span
                    className="font-bold mr-1.5"
                    style={{ color: msg.colorHex }}
                  >
                    {msg.username}
                    {msg.isHuman ? ' (You)' : ''}
                  </span>
                  <span className="text-slate-700">{msg.text}</span>
                </div>
                {msg.status === 'fastest' && (
                  <span className="text-[11px] font-mono font-bold text-amber-600 shrink-0">
                    ★ +2
                  </span>
                )}
                {msg.status === 'correct' && (
                  <span className="text-[11px] font-mono font-bold text-teal-600 shrink-0">
                    ✓ +1
                  </span>
                )}
                {msg.status === 'wrong' && (
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
                    ×
                  </span>
                )}
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>
    </aside>
  );
};
