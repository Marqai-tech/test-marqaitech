"use client";

import { useRef, useState } from "react";
import { X, Camera, Mail, Briefcase, Building2 } from "lucide-react";
import { Avatar } from "./Avatar";
import { fullName, formatLastSeen, isOnline } from "./types";
import type { EmployeeLite } from "./types";

interface ProfileModalProps {
  employee: EmployeeLite;
  isMe: boolean;
  onClose: () => void;
  onUploadPhoto: (dataUrl: string) => Promise<void>;
}

export function ProfileModal({ employee, isMe, onClose, onUploadPhoto }: ProfileModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleFile = async (file: File) => {
    setErr(null);
    if (!file.type.startsWith("image/")) {
      setErr("Please choose an image file.");
      return;
    }
    if (file.size > 1_500_000) {
      setErr("Image is too large. Please use one under ~1MB.");
      return;
    }
    setUploading(true);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await onUploadPhoto(reader.result as string);
        } catch (e) {
          setErr(e instanceof Error ? e.message : "Upload failed");
        } finally {
          setUploading(false);
        }
      };
      reader.onerror = () => {
        setErr("Could not read the file.");
        setUploading(false);
      };
      reader.readAsDataURL(file);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-gray-900">Profile</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={20} />
          </button>
        </div>

        <div className="flex flex-col items-center">
          <div className="relative">
            <Avatar
              name={fullName(employee)}
              src={employee.avatar}
              size={104}
              rounded="rounded-full"
              online={isOnline(employee.lastSeenAt)}
            />
            {isMe && (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="absolute -bottom-1 -right-1 flex h-9 w-9 items-center justify-center rounded-full border-2 border-white bg-[#40189D] text-white shadow transition hover:bg-[#321175] disabled:opacity-60"
                title="Change your photo"
              >
                <Camera size={16} />
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = "";
              }}
            />
          </div>
          <div className="mt-3 text-xl font-semibold text-gray-900">{fullName(employee)}</div>
          {employee.title && <div className="text-sm text-gray-500">{employee.title}</div>}
          <div className="mt-1 text-xs font-medium" style={{ color: isOnline(employee.lastSeenAt) ? "#22C55E" : "#9ca3af" }}>
            {formatLastSeen(employee.lastSeenAt)}
          </div>
        </div>

        {err && (
          <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{err}</div>
        )}
        {uploading && (
          <div className="mt-3 text-center text-sm text-gray-500">Uploading…</div>
        )}

        <div className="mt-5 space-y-3 border-t border-gray-100 pt-4 text-sm">
          {employee.department && (
            <div className="flex items-center gap-3 text-gray-700">
              <Building2 size={16} className="text-gray-400" />
              <span>{employee.department}</span>
            </div>
          )}
          {employee.title && (
            <div className="flex items-center gap-3 text-gray-700">
              <Briefcase size={16} className="text-gray-400" />
              <span>{employee.title}</span>
            </div>
          )}
          {"email" in employee && (employee as { email?: string }).email && (
            <div className="flex items-center gap-3 text-gray-700">
              <Mail size={16} className="text-gray-400" />
              <span className="truncate">{(employee as { email: string }).email}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
