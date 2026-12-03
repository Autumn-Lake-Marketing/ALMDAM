"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { Tooltip } from "@/app/components/ui/Tooltip";

type Item = {
  id: string;
  kind: string;
  title: string;
  link_path: string | null;
  created_at: string;
  read_at: string | null;
};

type Payload = {
  items: Item[];
  unread: number;
  review_pending: number;
  review_title: string | null;
};

function relativeTime(iso: string, now = Date.now()): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function NotificationBell({ userId, reviewQueue }: { userId: string; reviewQueue: boolean }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Payload | null>(null);
  const [live, setLive] = useState<Item[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const sinceRef = useRef(new Date().toISOString());

  const load = useCallback(async (since?: string) => {
    const query = since ? `?since=${encodeURIComponent(since)}&limit=20` : "?limit=20";
    const response = await fetch(`/api/notifications${query}`, { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as Payload;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load().then((payload) => {
      if (!cancelled && payload) {
        setData(payload);
        const newest = payload.items[0]?.created_at;
        if (newest) sinceRef.current = newest;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    let poll: number | null = null;
    let subscribed = false;
    let remove: (() => void) | null = null;
    const startPoll = () => {
      if (poll != null) return;
      poll = window.setInterval(() => {
        void load(sinceRef.current).then((payload) => {
          if (!payload) return;
          if (payload.items.length > 0) {
            setLive((current) => {
              const seen = new Set(current.map((item) => item.id));
              const added = payload.items.filter((item) => !seen.has(item.id));
              return added.length > 0 ? [...added, ...current].slice(0, 20) : current;
            });
            sinceRef.current = payload.items[0].created_at;
          }
          setData((current) =>
            current
              ? { ...current, unread: payload.unread, review_pending: payload.review_pending, review_title: payload.review_title }
              : payload,
          );
        });
      }, 60_000);
    };
    const giveUp = window.setTimeout(startPoll, 10_000);
    void import("@/lib/supabase/browser")
      .then(({ createSupabaseBrowserClient }) => {
        if (cancelled) return null;
        try {
          return createSupabaseBrowserClient();
        } catch {
          return null;
        }
      })
      .then((supabase) => {
        if (cancelled || !supabase) {
          if (!cancelled && !supabase) startPoll();
          return;
        }
        const channel = supabase
          .channel(`notifications:${userId}`)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "asset_library",
              table: "notifications",
              filter: `recipient_user_id=eq.${userId}`,
            },
            (message) => {
              const row = message.new as Item;
              if (!row?.id) return;
              setLive((current) => [row, ...current.filter((item) => item.id !== row.id)].slice(0, 20));
              setData((current) => (current ? { ...current, unread: current.unread + 1 } : current));
            },
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              subscribed = true;
              window.clearTimeout(giveUp);
              if (poll != null) {
                window.clearInterval(poll);
                poll = null;
              }
            }
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              if (!subscribed) startPoll();
            }
          });
        remove = () => {
          void supabase.removeChannel(channel);
        };
      })
      .catch(() => {
        if (!cancelled) startPoll();
      });
    return () => {
      cancelled = true;
      window.clearTimeout(giveUp);
      if (poll != null) window.clearInterval(poll);
      remove?.();
    };
  }, [load, userId]);

  useEffect(() => {
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, []);

  const items = [...live, ...(data?.items ?? []).filter((item) => !live.some((row) => row.id === item.id))].slice(0, 20);
  const unread = data?.unread ?? 0;
  const showReview = reviewQueue && (data?.review_pending ?? 0) > 0;

  async function markAll() {
    await fetch("/api/notifications/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    setData((current) =>
      current
        ? { ...current, unread: 0, items: current.items.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })) }
        : current,
    );
    setLive((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
  }

  return (
    <div className="relative" ref={rootRef}>
      <Tooltip label="Notifications" ariaLabel={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}>
        <button
          type="button"
          className="btn btn-ghost btn-icon relative"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((value) => !value)}
        >
          <Bell className="!h-5 !w-5" aria-hidden />
          {unread > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-solid px-1 text-[10px] font-semibold text-white">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </button>
      </Tooltip>
      {open ? (
        <div className="card absolute right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] p-2 shadow-pop" role="dialog" aria-label="Notifications">
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <p className="text-sm font-medium text-ink">Notifications</p>
            <button type="button" className="text-xs font-medium text-ink-muted hover:text-ink" onClick={() => void markAll()}>
              Mark all read
            </button>
          </div>
          <ul className="max-h-80 overflow-y-auto">
            {showReview ? (
              <li>
                <Link href="/review" className="block rounded-md px-2 py-2 hover:bg-subtle" onClick={() => setOpen(false)}>
                  <span className="block text-sm text-ink">{data?.review_title}</span>
                  <span className="text-xs text-ink-muted">Review</span>
                </Link>
              </li>
            ) : null}
            {items.length === 0 && !showReview ? (
              <li className="px-2 py-3 text-sm text-ink-muted">No notifications yet.</li>
            ) : null}
            {items.map((item) =>
              item.kind === "review_request" && item.link_path ? (
                // Asked to review a file: a Review button opens just that file.
                <li key={item.id} className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-subtle">
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm ${item.read_at ? "text-ink-muted" : "font-medium text-ink"}`}>{item.title}</span>
                    <span className="text-xs text-ink-muted">{relativeTime(item.created_at)}</span>
                  </span>
                  <Link href={item.link_path} className="btn btn-primary btn-sm shrink-0" onClick={() => setOpen(false)}>
                    Review
                  </Link>
                </li>
              ) : (
                <li key={item.id}>
                  <Link
                    href={item.link_path || "/notifications"}
                    className="block rounded-md px-2 py-2 hover:bg-subtle"
                    onClick={() => setOpen(false)}
                  >
                    <span className={`block text-sm ${item.read_at ? "text-ink-muted" : "font-medium text-ink"}`}>{item.title}</span>
                    <span className="text-xs text-ink-muted">{relativeTime(item.created_at)}</span>
                  </Link>
                </li>
              ),
            )}
          </ul>
          <Link href="/notifications" className="block px-2 py-2 text-xs font-medium text-ink-muted hover:text-ink" onClick={() => setOpen(false)}>
            View all
          </Link>
        </div>
      ) : null}
    </div>
  );
}
