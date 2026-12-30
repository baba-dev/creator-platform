import Image from "next/image";

import { Icon } from "@/components/ui/icon";
import {
  jobStatus,
  mediaIcon,
  thumbnailUrl,
  type JobTone,
} from "@/lib/job-display";
import { cn } from "@/lib/utils";

const tones: Record<JobTone, string> = {
  success: "text-success",
  warning: "text-foreground [&>span]:bg-warning",
  destructive: "text-destructive",
  info: "text-info",
  muted: "text-muted-foreground",
};

export function JobStatusLabel({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const { label, tone } = jobStatus(status);
  return (
    <strong
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold",
        tones[tone],
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {label}
    </strong>
  );
}

/** Private, bounded thumbnail with a quiet fallback for media without one. */
export function MediaThumb({
  asset,
  kind,
  task,
  className,
}: {
  asset?: { id: string; variants?: { kind: string }[] } | null;
  kind: string;
  task?: string | null;
  className?: string;
}) {
  const url = thumbnailUrl(asset);
  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden bg-surface-sunken text-muted-foreground",
        className,
      )}
    >
      {url ? (
        <Image
          unoptimized
          src={url}
          alt=""
          fill
          sizes="(max-width: 640px) 50vw, 320px"
          className="object-cover"
        />
      ) : (
        <Icon name={mediaIcon(kind, task)} className="size-6" />
      )}
      {url && kind === "VIDEO" ? (
        <span className="absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-background/90 text-foreground">
          <Icon name="video" className="size-3.5" />
        </span>
      ) : null}
    </span>
  );
}
