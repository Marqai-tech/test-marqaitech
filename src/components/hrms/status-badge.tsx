import { Badge } from "@/components/ui/badge";
import { STATUS_META } from "@/components/hrms/status-config";
import type { InterviewStatus } from "@/lib/interviews";
import { STATUS_LABELS } from "@/lib/interviews";
import { cn } from "@/lib/utils";

export function StatusBadge({
  status,
  className,
}: {
  status: InterviewStatus;
  className?: string;
}) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 whitespace-nowrap font-semibold", meta.badgeClass, className)}
    >
      <Icon className="size-3.5" aria-hidden />
      {STATUS_LABELS[status]}
    </Badge>
  );
}
