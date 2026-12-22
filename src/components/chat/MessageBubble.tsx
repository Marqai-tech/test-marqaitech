'use client';

/**
 * MessageBubble — one message row in the Teams-style feed (Task 3-c).
 *
 *  - Own messages: right-aligned purple `bg-[#5B3FD4]` bubble with the seen
 *    tick (TbChecks sky-blue once `status === 'seen'`, grey TbCheck before).
 *  - Others: left-aligned white bordered bubble + sender name (groups) and
 *    the presence-aware <EmployeeAvatar>.
 *  - Image messages render an inline rounded image (click → lightbox);
 *    file messages render <FileCard>; replies render a nested quote whose
 *    click asks the parent to flash the quoted message via data-message-id.
 *
 * NOTE (scroll rule): this component never scrolls the page — callers do the
 * container-scoped scrolling.
 */

import { TbAlertCircle, TbCheck, TbChecks, TbCornerUpLeft } from 'react-icons/tb';
import EmployeeAvatar from '@/components/EmployeeAvatar';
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

export default function MessageBubble({
  message,
  isOwn,
  isGroup,
  grouped,
  senderName,
  highlight,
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

  return (
    <div
      data-message-id={message.id}
      className={`group relative flex w-full transition-colors duration-500 ${
        own ? 'justify-end' : 'justify-start'
      } ${grouped ? 'mt-0.5' : 'mt-3'} ${
        highlight ? 'rounded-xl bg-[#EDE9FB]/80 ring-2 ring-inset ring-[#5B3FD4]/50' : ''
      }`}
    >
      {/* Hover reply action */}
      {onReply && (
        <button
          type="button"
          onClick={onReply}
          aria-label="Reply"
          title="Reply"
          className={`absolute -top-3 z-10 rounded-lg border border-[#EDEBE9] bg-white p-1.5 text-[#6E7079] opacity-0 shadow-md transition-opacity hover:text-[#5B3FD4] focus:opacity-100 group-hover:opacity-100 ${
            own ? 'right-4' : 'left-12'
          }`}
        >
          <TbCornerUpLeft className="h-4 w-4" />
        </button>
      )}
      {/* Avatar column (received only — own rows keep the clean no-photo layout) */}
      {!own && (
        <div className="w-9 shrink-0">
          {!grouped && (
            <EmployeeAvatar
              userId={message.senderId}
              name={senderName}
              photo={message.sender?.avatar}
              sizeClass="h-9 w-9"
              dotSizeClass="h-2.5 w-2.5"
            />
          )}
        </div>
      )}

      <div className={`flex min-w-0 max-w-[75%] flex-col ${own ? 'items-end' : 'items-start'}`}>
        {/* Sender name — groups only, first row of a run */}
        {!own && !grouped && isGroup && (
          <p className="mb-0.5 text-xs font-semibold text-[#5B3FD4]">{senderName}</p>
        )}

        <div
          className={`relative rounded-2xl px-3.5 py-2 shadow-sm ${
            own
              ? 'rounded-br-md bg-[#5B3FD4] text-white'
              : 'rounded-bl-md border border-[#EEEFF4] bg-white text-[#1B1D21]'
          } ${message.failed ? 'ring-2 ring-red-400' : ''} ${message.pending ? 'opacity-80' : ''}`}
        >
          {/* Reply quote */}
          {parent && (
            <button
              type="button"
              onClick={() => onQuoteClick?.(parent.id)}
              title="Jump to quoted message"
              className={`mb-1.5 block w-full rounded border-l-2 px-2 py-1 text-left text-xs ${
                own ? 'border-white/70 bg-black/5 text-white/90' : 'border-[#5B3FD4] bg-black/5 text-[#4B4E57]'
              }`}
            >
              <span className={`block font-semibold ${own ? 'text-white' : 'text-[#5B3FD4]'}`}>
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
            <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
          )}
        </div>

        {/* Meta row */}
        <div
          className={`mt-0.5 flex items-center gap-1 text-[10px] text-[#8A8A98] ${
            own ? 'flex-row' : ''
          }`}
        >
          <span>{timeLabel(message.createdAt)}</span>
          {message.pending && <span className="italic">Sending…</span>}
          {message.failed && (
            <button
              type="button"
              onClick={() => onRetry?.(message)}
              className="flex items-center gap-0.5 font-semibold text-red-500 hover:underline"
              title="Retry sending this message"
            >
              <TbAlertCircle className="h-3 w-3" />
              Not delivered — retry
            </button>
          )}
          {own && !message.pending && !message.failed && (
            seen ? (
              <TbChecks className="h-3.5 w-3.5 text-sky-500" title="Seen" aria-label="Seen" />
            ) : (
              <TbCheck className="h-3.5 w-3.5 text-gray-200" title="Sent" aria-label="Sent" />
            )
          )}
        </div>
      </div>
    </div>
  );
}
