'use client';

/**
 * EmojiPicker — compact popover grid (~48 emojis) for the chat composer.
 * Escape and click-outside both close it; selection inserts at the caret
 * (the parent owns caret handling via its textarea ref).
 */

import { useEffect, useRef } from 'react';

const EMOJIS: string[] = [
  '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣',
  '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😜',
  '🤔', '🤗', '🤝', '👍', '👎', '👏', '🙏', '💪',
  '🔥', '🎉', '🎊', '✅', '❌', '⚡', '🚀', '💡',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🤍', '💯',
  '😮', '😢', '😭', '😡', '🥳', '😴', '🤒', '☕',
];

export interface EmojiPickerProps {
  onPick: (emoji: string) => void;
  onClose: () => void;
}

export default function EmojiPicker({ onPick, onClose }: EmojiPickerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Escape closes (event callback — never a synchronous setState in the effect body).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Click-outside closes.
  useEffect(() => {
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [onClose]);

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Emoji picker"
      className="absolute bottom-full left-0 z-40 mb-2 w-64 rounded-xl border border-[#EEEFF4] bg-white p-2 shadow-lg"
    >
      <div className="grid max-h-44 grid-cols-8 gap-0.5 overflow-y-auto [scrollbar-width:thin]">
        {EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            tabIndex={0}
            aria-label={`Insert ${emoji}`}
            title={`Insert ${emoji}`}
            onClick={() => onPick(emoji)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-lg leading-none transition-colors hover:bg-[#EDE9FB]"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
