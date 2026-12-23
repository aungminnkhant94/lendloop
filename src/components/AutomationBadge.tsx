"use client";

import { AlertTriangle, Bell, CheckCircle2 } from "lucide-react";
import { formatRelativeTime } from "@/lib/categories";

export interface AutomationEventSummary {
  id: string;
  eventType: string;
  status: "dispatched" | "sent" | "failed";
  summary: string;
  createdAt: number;
}

export function AutomationBadge({ events }: { events: AutomationEventSummary[] }) {
  if (!events || events.length === 0) return null;
  const latest = events[0];

  const isFailed = latest.status === "failed";
  const isSent = latest.status === "sent";

  const tone = isFailed
    ? "border-rose-200 bg-rose-50 text-rose-800"
    : isSent
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : "border-slate-200 bg-slate-50 text-slate-700";

  return (
    <div
      className={`mt-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${tone}`}
      title={`Latest n8n event (${latest.eventType}): ${latest.summary}`}
    >
      {isFailed ? (
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      ) : isSent ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      ) : (
        <Bell className="h-3.5 w-3.5 shrink-0" />
      )}
      <span>
        {latest.summary} · {formatRelativeTime(latest.createdAt)}
      </span>
    </div>
  );
}
