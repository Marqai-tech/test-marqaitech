"use client";

import { useState } from "react";
import { FileText, Image as ImageIcon, Download, Eye, Paperclip, Video } from "lucide-react";
import type { Attachment } from "./types";

function humanSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function saveAttachment(a: Attachment) {
  const url = a.dataUrl || a.url;
  if (!url) return;
  const link = document.createElement("a");
  link.href = url;
  link.download = a.name || "download";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function viewAttachment(a: Attachment) {
  const url = a.dataUrl || a.url;
  if (!url) return;
  if (a.url && !a.dataUrl) {
    // External link (e.g. a meeting URL) — open in a new tab.
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  // For data URLs (images / PDFs) open in a new tab so the browser viewer shows.
  const win = window.open();
  if (win) {
    win.document.write(
      `<title>${a.name}</title><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#1f2937"><iframe src="${url}" style="border:0;width:100vw;height:100vh"></iframe></body>`
    );
    win.document.close();
  }
}

export function AttachmentCard({
  a,
  onPreview,
}: {
  a: Attachment;
  onPreview?: (a: Attachment) => void;
}) {
  const isImage = a.type?.startsWith("image/") && a.dataUrl;
  const isPdf = a.type === "application/pdf" && a.dataUrl;
  const isMeeting = a.type === "meeting";

  if (isMeeting) {
    const label = a.method === "google" ? "Google Meet" : "Video Meeting";
    return (
      <a
        href={a.url}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 flex w-64 items-center gap-3 rounded-xl border border-[#40189D]/20 bg-[#40189D]/5 p-3 transition hover:bg-[#40189D]/10"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#40189D] text-white">
          <Video size={20} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-[#40189D]">{label}</div>
          <div className="truncate text-xs text-gray-500">
            {a.code ? `Code: ${a.code}` : "Tap to join"}
          </div>
        </div>
      </a>
    );
  }

  return (
    <div className="mt-1 flex w-72 items-center gap-3 rounded-xl border border-gray-200 bg-white p-2">
      <button
        type="button"
        onClick={() => (isImage && onPreview ? onPreview(a) : viewAttachment(a))}
        className="flex h-11 w-11 flex-shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-gray-100"
        title={isImage ? "Preview image" : "Open file"}
      >
        {isImage ? (
          <img src={a.dataUrl} alt={a.name} className="h-full w-full object-cover" />
        ) : isPdf ? (
          <FileText size={22} className="text-red-500" />
        ) : (
          <Paperclip size={20} className="text-gray-500" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-gray-800">{a.name}</div>
        <div className="text-xs text-gray-400">{humanSize(a.size)}</div>
        <div className="mt-1 flex items-center gap-1">
          <button
            type="button"
            onClick={() => (isImage && onPreview ? onPreview(a) : viewAttachment(a))}
            className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 transition hover:bg-gray-200"
          >
            <Eye size={13} /> View
          </button>
          <button
            type="button"
            onClick={() => saveAttachment(a)}
            className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700 transition hover:bg-gray-200"
          >
            <Download size={13} /> Save
          </button>
        </div>
      </div>
    </div>
  );
}

export function AttachmentLightbox({
  attachment,
  onClose,
}: {
  attachment: Attachment | null;
  onClose: () => void;
}) {
  if (!attachment) return null;
  const isImage = attachment.type?.startsWith("image/") && attachment.dataUrl;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      onClick={onClose}
    >
      <div
        className="relative max-h-full max-w-4xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm text-white/90">
            {isImage ? <ImageIcon size={16} /> : <FileText size={16} />}
            <span className="max-w-[60vw] truncate">{attachment.name}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => saveAttachment(attachment)}
              className="inline-flex items-center gap-1 rounded-md bg-white/10 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-white/20"
            >
              <Download size={15} /> Save
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-white/10 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-white/20"
            >
              Close
            </button>
          </div>
        </div>
        {isImage ? (
           
          <img
            src={attachment.dataUrl}
            alt={attachment.name}
            className="max-h-[80vh] max-w-full rounded-lg object-contain"
          />
        ) : (
          <iframe
            src={attachment.dataUrl}
            title={attachment.name}
            className="h-[80vh] w-[80vw] max-w-4xl rounded-lg bg-white"
          />
        )}
      </div>
    </div>
  );
}
