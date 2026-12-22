'use client';

/**
 * FileCard — attachment tile inside a message bubble (messageType 'file').
 * Renders the file icon + name + size and a download anchor that hits
 * GET /api/chat/files/<id>?token=…&download=1 (authorized, forced attachment).
 */

import { TbDownload, TbFileText } from 'react-icons/tb';
import { fileDownloadSrc } from './types';

export interface FileCardProps {
  fileName: string;
  fileUrl: string;
  sizeBytes?: number | null;
  /** 'own' renders on the purple bubble (white text), 'other' on the white one. */
  variant?: 'own' | 'other';
}

function formatBytes(n?: number | null): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export default function FileCard({ fileName, fileUrl, sizeBytes, variant = 'other' }: FileCardProps) {
  const own = variant === 'own';
  const size = formatBytes(sizeBytes);
  return (
    <a
      href={fileDownloadSrc(fileUrl)}
      download={fileName}
      title={`Download ${fileName}`}
      className={`flex max-w-xs items-center gap-2 rounded-xl px-2.5 py-2 transition-colors ${
        own
          ? 'bg-white/15 text-white hover:bg-white/25'
          : 'border border-[#EEEFF4] bg-white text-[#1B1D21] hover:bg-[#F5F6FA]'
      }`}
    >
      <span
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
          own ? 'bg-white/20' : 'bg-[#EDE9FB] text-[#5B3FD4]'
        }`}
      >
        <TbFileText className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{fileName}</span>
        <span className={`block text-xs ${own ? 'text-white/70' : 'text-[#8A8A98]'}`}>
          {size ? `${size} · ` : ''}Download
        </span>
      </span>
      <TbDownload className={`h-4 w-4 shrink-0 ${own ? 'text-white/80' : 'text-[#5B3FD4]'}`} />
    </a>
  );
}
