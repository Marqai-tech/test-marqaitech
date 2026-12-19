'use client';

/**
 * InteractiveHoverButton — the magic-ui (@magicui/interactive-hover-button)
 * interactive button, ported for this app. Used on the Punch Configuration
 * landing cards: a "pill" button whose label slides away on hover while an
 * arrow + copy slides in — clicking opens the card's configuration screen.
 *
 * The upstream snippet relies on shadcn tokens (--background/--primary/
 * --primary-foreground); this app's theme defines --background but not the
 * primary pair, so the pill uses the app's emerald brand directly.
 */
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export function InteractiveHoverButton({
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        'group relative w-auto cursor-pointer overflow-hidden rounded-full border border-slate-200 bg-white p-2 px-6 text-center text-sm font-semibold text-slate-700 transition-colors hover:border-emerald-300',
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-center gap-2">
        <div className="h-2 w-2 rounded-full bg-emerald-500 transition-all duration-300 group-hover:scale-[100.8]" />
        <span className="inline-block transition-all duration-300 group-hover:translate-x-12 group-hover:opacity-0">
          {children}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="absolute top-0 z-10 flex h-full w-full translate-x-12 items-center justify-center gap-2 bg-emerald-500 text-white opacity-0 transition-all duration-300 group-hover:-translate-x-5 group-hover:opacity-100"
      >
        <span>{children}</span>
        <ArrowRight />
      </div>
    </button>
  );
}
