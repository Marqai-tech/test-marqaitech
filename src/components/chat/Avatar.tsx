"use client";

import { avatarColor, initials } from "./types";

interface AvatarProps {
  name: string;
  src?: string | null;
  size?: number;
  rounded?: string; // default rounded-full (Jobie uses circular avatars)
  online?: boolean;
  className?: string;
}

export function Avatar({
  name,
  src,
  size = 44,
  rounded = "rounded-full",
  online,
  className = "",
}: AvatarProps) {
  const dim = { width: size, height: size };
  const showImg = src && src.length > 0;
  return (
    <div
      className={`relative inline-flex flex-shrink-0 ${rounded} overflow-hidden ${className}`}
      style={dim}
    >
      {showImg ? (
        <img
          src={src as string}
          alt={name}
          width={size}
          height={size}
          className="h-full w-full object-cover"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center font-semibold text-white"
          style={{ backgroundColor: avatarColor(name), fontSize: size * 0.38 }}
        >
          {initials({ firstName: name.split(" ")[0] ?? "", lastName: name.split(" ")[1] ?? "" })}
        </div>
      )}
      {online !== undefined && (
        <span
          className={`absolute bottom-0 right-0 block rounded-full border-2 border-white ${
            online ? "bg-[#22C55E]" : "bg-gray-400"
          }`}
          style={{ width: size * 0.28, height: size * 0.28 }}
        />
      )}
    </div>
  );
}
