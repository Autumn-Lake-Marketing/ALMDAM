"use client";

import { useRef, useState } from "react";

/**
 * A video played from R2 (Cloudinary removal, part C). `src` is the page's signed `/api/media`
 * link: the media route re-checks the file and redirects to a presigned R2 URL that lasts at most
 * 15 minutes (lib/video-media-rules.ts VIDEO_PLAY_MAX_SECONDS). When that URL runs out during a
 * long viewing (a network error once the video had loaded), the player asks the page's link again
 * (a fresh check and a fresh URL; `?r=` only makes the browser fetch it anew, the route ignores
 * it) and picks up where it was. When the refreshed link is refused, or the source cannot be
 * played at all (a type this browser refuses, a broken file), `onRefused` shows the still or the
 * file-type card instead.
 */
export function VideoPlayer({
  src,
  poster,
  className,
  label,
  onRefused,
}: {
  src: string;
  poster?: string;
  className: string;
  label: string;
  onRefused: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const resume = useRef<{ time: number; play: boolean } | null>(null);
  const loaded = useRef(false);
  /** Set from play / pause, so a browser that pauses on the error still knows it was playing. */
  const playing = useRef(false);
  /** A reload is on its way: errors until it has loaded mean the refreshed link was refused. */
  const reloading = useRef(false);
  const shown = attempt === 0 ? src : `${src}${src.includes("?") ? "&" : "?"}r=${attempt}`;
  return (
    <video
      key={attempt}
      ref={ref}
      src={shown}
      controls
      poster={poster}
      preload="metadata"
      className={className}
      onPlay={() => {
        playing.current = true;
      }}
      onPause={() => {
        if (!reloading.current) playing.current = false;
      }}
      onLoadedMetadata={() => {
        const el = ref.current;
        const at = resume.current;
        resume.current = null;
        if (el && at) {
          el.currentTime = at.time;
          if (at.play) void el.play().catch(() => undefined);
        }
        loaded.current = true;
        reloading.current = false;
      }}
      onError={() => {
        const el = ref.current;
        if (reloading.current) {
          onRefused();
          return;
        }
        const network = el?.error?.code === 2; // MediaError.MEDIA_ERR_NETWORK: the R2 URL ran out
        if (network && loaded.current) {
          resume.current = { time: el?.currentTime ?? 0, play: playing.current };
          loaded.current = false;
          reloading.current = true;
          setAttempt((n) => n + 1);
          return;
        }
        onRefused();
      }}
    >
      {label}
    </video>
  );
}
