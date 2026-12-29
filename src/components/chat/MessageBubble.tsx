'use client';

/**
 * MessageBubble — one message row in the Jobie-template feed
 * (https://jobie.dexignzone.com/xhtml/chat.html — main-content chat).
 *
 * VISUAL CONTRACT (Jobie `chatbox-wrapper` tokens, exact):
 *  - Own messages: right-aligned `#40189D` purple bubble, white text.
 *  - Others: left-aligned `#E2E3E5` (Jobie --bs-light) bubble, `#2C2C2C` text.
 *  - Both: 12px radius (Jobie --bs-border-radius), 10px 15px padding,
 *    13px font at weight 500 — no border, no shadow.
 *  - No per-message avatars (the template's main chat has none); group runs
 *    show the sender name above the first bubble only.
 *  - Time + seen ticks render BELOW the LAST bubble of a run (Jobie
 *    `message-time` — 11px, weight 500, #888) via the `showMeta` prop.
 *
 * FUNCTIONAL CONTRACT (unchanged): image messages render an inline rounded
 * image (click → lightbox); file messages render <FileCard>; replies render
 * a nested quote whose click asks the parent to flash the quoted message
 * via data-message-id; `@Full Name` mention tokens render as highlighted
 * blue pills in BOTH own and received bubbles; failed messages offer retry.
 *
 * NOTE (scroll rule): this component never scrolls the page — callers do the
 * container-scoped scrolling.
 */

import type { ReactNode } from 'react';
import { TbAlertCircle, TbCheck, TbChecks, TbCornerUpLeft } from 'react-icons/tb';
import FileCard from './FileCard';
import { withFileToken, type MessageDTO } from './types';

export interface MessageBubbleProps {
  message: MessageDTO;
  isOwn: boolean;
  /** Groups show the sender's full name above non-grouped bubbles. */
  isGroup: boolean;
  /** True when this row continues the same sender within 5 minutes. */
  grouped: boolean;
  senderName: string;
  highlight: boolean;
  /** Issue 1 — the conversation's member full names; `@<name>` tokens in
   *  the body render as highlighted blue mention pills. */
  mentionNames?: string[];
  /** Jobie look — meta (time + ticks) shows only on the LAST row of a run;
   *  pending/failed rows always show their meta regardless. */
  showMeta?: boolean;
  onQuoteClick?: (messageId: string) => void;
  onImageOpen?: (src: string, alt: string) => void;
  onRetry?: (message: MessageDTO) => void;
  /** Hover action — stages this message as the reply target in the composer. */
  onReply?: () => void;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function snippet(text: string, max = 90): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * Issue 1 — render a message body with `@<Full Name>` mention tokens styled
 * as highlighted blue pills. `mentionNames` is the OPEN conversation's
 * member roster (longest-first alternation prevents a shorter name from
 * eating a longer one), so own and received bubbles render identically —
 * including after a page reload. Falls back to the plain string when there
 * are no member names or the body has no '@'.
 */
function renderBodyWithMentions(body: string, mentionNames?: string[]): ReactNode {
  if (!body || !body.includes('@') || !mentionNames || mentionNames.length === 0) return body;
  const names = Array.from(new Set(mentionNames.map((n) => n.trim()).filter(Boolean)))
    .sort((a, b) => b.length - a.length);
  if (names.length === 0) return body;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let re: RegExp;
  try {
    re = new RegExp(`@(${names.map(esc).join('|')})(?=[\\s.,!?;:]|$)`, 'g');
  } catch {
    return body;
  }
  const parts: React.ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = re.exec(body)) !== null) {
    if (match.index > last) parts.push(body.slice(last, match.index));
    parts.push(
      <span
        key={`mention-${key++}`}
        className="inline-flex items-center rounded-md bg-[#3B82F6] px-1.5 py-0.5 text-[0.92em] font-semibold leading-tight text-white"
      >
        @{match[1]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return parts.length > 0 ? parts : body;
}

export default function MessageBubble({
  message,
  isOwn,
  isGroup,
  grouped,
  senderName,
  highlight,
  mentionNames,
  showMeta,
  onQuoteClick,
  onImageOpen,
  onRetry,
  onReply,
}: MessageBubbleProps) {
  const own = isOwn;
  const seen = message.status === 'seen';
  const isImage = message.messageType === 'image' && Boolean(message.fileUrl);
  const isFile = message.messageType === 'file' && Boolean(message.fileUrl);
  const parent = message.parentMessage;
  const metaVisible = showMeta !== false || message.pending || message.failed;

  return (
    <div
      data-message-id={message.id}
      className={`group relative flex w-full transition-colors duration-500 ${
        own ? 'justify-end' : 'justify-start'
      } ${grouped ? 'mt-[5px]' : 'mt-4'} ${
        highlight ? 'rounded-xl bg-[#E8E3F3]/80 ring-2 ring-inset ring-[#40189D]/50' : ''
      }`}
    >
      {/* Hover reply action */}
      {onReply && (
        <button
          type="button"
          onClick={onReply}
          aria-label="Reply"
          title="Reply"
          className={`absolute -top-3 z-10 rounded-lg border border-[#e9e9e9] bg-white p-1.5 text-[#888888] opacity-0 shadow-md transition-opacity hover:text-[#40189D] focus:opacity-100 group-hover:opacity-100 ${
            own ? 'right-4' : 'left-4'
          }`}
        >
          <TbCornerUpLeft className="h-4 w-4" />
        </button>
      )}

      <div className={`flex min-w-0 max-w-[75%] flex-col ${own ? 'items-end' : 'items-start'}`}>
        {/* Sender name — groups only, first row of a run */}
        {!own && !grouped && isGroup && (
          <p className="mb-1 text-xs font-semibold text-[#40189D]">{senderName}</p>
        )}

        {/* Jobie bubble — 12px radius, 10px 15px padding, 13px/500 */}
        <div
          className={`relative rounded-xl px-[15px] py-[10px] text-[13px] font-medium ${
            own
              ? 'bg-[#40189D] text-white'
              : 'bg-[#E2E3E5] text-[#2C2C2C]'
          } ${message.failed ? 'ring-2 ring-[#FF6746]' : ''} ${message.pending ? 'opacity-80' : ''}`}
        >
          {/* Reply quote */}
          {parent && (
            <button
              type="button"
              onClick={() => onQuoteClick?.(parent.id)}
              title="Jump to quoted message"
              className={`mb-1.5 block w-full rounded-md border-l-2 px-2 py-1 text-left text-xs ${
                own
                  ? 'border-white/70 bg-white/10 text-white/90'
                  : 'border-[#40189D]/60 bg-white/70 text-[#555555]'
              }`}
            >
              <span className={`block font-semibold ${own ? 'text-white' : 'text-[#40189D]'}`}>
                {parent.senderName || 'Message'}
              </span>
              <span className="block truncate">
                {parent.fileName ? `📎 ${parent.fileName}` : snippet(parent.content) || 'Original message unavailable'}
              </span>
            </button>
          )}

          {/* Body */}
          {isImage && message.fileUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- same-origin authorized file endpoint
            <img
              src={withFileToken(message.fileUrl)}
              alt={message.fileName || 'Shared image'}
              loading="lazy"
              onClick={() =>
                onImageOpen?.(withFileToken(message.fileUrl), message.fileName || 'Shared image')
              }
              className="max-w-xs cursor-zoom-in rounded-xl object-cover"
            />
          ) : isFile && message.fileUrl ? (
            <FileCard
              fileName={message.fileName || 'Attachment'}
              fileUrl={message.fileUrl}
              variant={own ? 'own' : 'other'}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words">{renderBodyWithMentions(message.content, mentionNames)}</p>
          )}
        </div>

        {/* Jobie message-time — below the last bubble of the run (11px, #888) */}
        {metaVisible && (
          <div className="mt-1 flex items-center gap-1 text-[11px] font-medium text-[#888888]">
            <span>{timeLabel(message.createdAt)}</span>
            {message.pending && <span className="italic">Sending…</span>}
            {message.failed && (
              <button
                type="button"
                onClick={() => onRetry?.(message)}
                className="flex items-center gap-0.5 font-semibold text-[#FF6746] hover:underline"
                title="Retry sending this message"
              >
                <TbAlertCircle className="h-3 w-3" />
                Not delivered — retry
              </button>
            )}
            {own && !message.pending && !message.failed && (
              seen ? (
                <TbChecks className="h-3.5 w-3.5 text-[#1BD084]" title="Seen" aria-label="Seen" />
              ) : (
                <TbCheck className="h-3.5 w-3.5 text-[#888888]/60" title="Sent" aria-label="Sent" />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
