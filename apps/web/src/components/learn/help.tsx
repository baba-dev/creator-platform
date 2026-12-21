"use client";
import Link from "next/link";
import { CreatorsContact } from "@/components/learn/creators-contact";
import type { Route } from "next";
import { usePathname } from "next/navigation";
export function LearnHelp() {
  const path = usePathname();
  const topic = path.includes("/image")
    ? "images"
    : path.includes("/video")
      ? "video"
      : /\/(audio|speech|voice)/.test(path)
        ? "voice"
        : path.includes("/media-tools")
          ? "mediakit"
          : path.includes("/storage")
            ? "workspaces"
            : "getting-started";
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-1 px-5 py-4">
      {!/^\/app\/[^/]+\/billing\/?$/.test(path) ? <CreatorsContact /> : null}
      <Link
        href={`/learn/topics/${topic}` as Route}
        className="inline-flex min-h-10 items-center text-sm font-semibold text-primary"
      >
        Guides & help ↗
      </Link>
    </div>
  );
}
