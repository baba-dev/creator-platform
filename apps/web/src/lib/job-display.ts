import type { IconName } from "@/components/ui/icon";

export type JobTone = "success" | "warning" | "destructive" | "info" | "muted";

const statuses: Record<string, { label: string; tone: JobTone }> = {
  DRAFT: { label: "Draft", tone: "muted" },
  CREDIT_RESERVED: { label: "Queued", tone: "info" },
  QUEUED: { label: "Queued", tone: "info" },
  SUBMITTED: { label: "In progress", tone: "info" },
  PROCESSING: { label: "In progress", tone: "info" },
  SUCCEEDED: { label: "Ready", tone: "success" },
  FAILED: { label: "Failed", tone: "destructive" },
  CANCELLED: { label: "Cancelled", tone: "muted" },
  MANUAL_REVIEW: { label: "Needs review", tone: "warning" },
};

/** Customer wording for a job state. The label always carries the meaning. */
export function jobStatus(status: string): { label: string; tone: JobTone } {
  return (
    statuses[status] ?? {
      label: sentence(status),
      tone: "muted",
    }
  );
}

function sentence(value: string): string {
  const words = value
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function mediaLabel(kind: string, task?: string | null): string {
  if (task === "transcription") return "Transcript";
  if (kind === "VOICE" || kind === "AUDIO") return "Audio";
  return sentence(kind);
}

export function mediaIcon(kind: string, task?: string | null): IconName {
  if (task === "transcription" || kind === "TEXT") return "script";
  if (kind === "VIDEO") return "video";
  if (kind === "VOICE" || kind === "AUDIO") return "voice";
  return "image";
}

const settingLabels: Record<string, string> = {
  aspectRatio: "Aspect ratio",
  durationSeconds: "Duration",
  generateAudio: "Sound",
  outputFormat: "Format",
  outputCount: "Images",
  speechRate: "Speaking rate",
  voiceKey: "Voice",
  videoOutputFormat: "Format",
};

/** Settings a customer chose. Nested and internal request data is not shown. */
export function jobSettings(
  request: Record<string, unknown>,
): { label: string; value: string }[] {
  const hidden = new Set([
    "prompt",
    "text",
    "textPrompt",
    "sourceText",
    "speaker",
    "localeIntent",
    "schemaVersion",
    "task",
  ]);
  return Object.entries(request).flatMap(([key, value]) => {
    if (hidden.has(key) || /(?:Id|Ids|Keys)$/.test(key)) return [];
    if (value === "" || value === null) return [];
    if (!["string", "number", "boolean"].includes(typeof value)) return [];
    return [
      {
        label: settingLabels[key] ?? sentence(key),
        value:
          typeof value === "boolean"
            ? value
              ? "On"
              : "Off"
            : key === "durationSeconds"
              ? `${value} seconds`
              : /^[A-Z][A-Z_]+$/.test(String(value))
                ? sentence(String(value))
                : String(value),
      },
    ];
  });
}

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Muscat",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dateOnly = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Muscat",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** The workspace runs on Oman time, matching billing and history filters. */
export const formatDateTime = (value: Date | string): string =>
  dateTime.format(new Date(value));
export const formatDate = (value: Date | string): string =>
  dateOnly.format(new Date(value));

type PreviewAsset = { id: string; variants?: { kind: string }[] };

/** Lists use bounded derivatives only, never the private original. */
export function thumbnailUrl(
  asset: PreviewAsset | null | undefined,
): string | null {
  const kind = ["THUMBNAIL", "POSTER", "WAVEFORM"].find((wanted) =>
    asset?.variants?.some((variant) => variant.kind === wanted),
  );
  return asset && kind
    ? `/api/assets/${encodeURIComponent(asset.id)}/variant/${kind.toLowerCase()}`
    : null;
}
