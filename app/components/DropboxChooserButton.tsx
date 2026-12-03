"use client";

import { useEffect, useState } from "react";
import {
  DROPBOX_MAX_FILE_BYTES,
  parseChooserFiles,
  type DropboxFileRef,
} from "@/lib/dropbox";

type DropboxChooserApi = {
  choose: (options: {
    success: (files: unknown[]) => void;
    cancel?: () => void;
    linkType?: "preview" | "direct";
    multiselect?: boolean;
    folderselect?: boolean;
    sizeLimit?: number;
  }) => void;
};

declare global {
  interface Window {
    Dropbox?: DropboxChooserApi;
  }
}

function loadChooser(appKey: string): Promise<DropboxChooserApi> {
  if (window.Dropbox?.choose) return Promise.resolve(window.Dropbox);
  return new Promise((resolve, reject) => {
    const existing = document.getElementById("dropboxjs") as HTMLScriptElement | null;
    const onReady = () => {
      if (window.Dropbox?.choose) resolve(window.Dropbox);
      else reject(new Error("Dropbox Chooser did not load."));
    };
    if (existing) {
      if (window.Dropbox?.choose) {
        onReady();
        return;
      }
      existing.addEventListener("load", onReady, { once: true });
      existing.addEventListener("error", () => reject(new Error("Could not load Dropbox Chooser.")), {
        once: true,
      });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://www.dropbox.com/static/api/2/dropins.js";
    script.id = "dropboxjs";
    script.dataset.appKey = appKey;
    script.onload = onReady;
    script.onerror = () => reject(new Error("Could not load Dropbox Chooser."));
    document.body.appendChild(script);
  });
}

export function DropboxChooserButton({
  appKey,
  disabled,
  onChoose,
}: {
  appKey: string;
  disabled?: boolean;
  onChoose: (files: DropboxFileRef[]) => void;
}) {
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!appKey) return;
    let cancelled = false;
    loadChooser(appKey)
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Dropbox Chooser failed to load.");
      });
    return () => {
      cancelled = true;
    };
  }, [appKey]);

  if (!appKey) return null;

  async function openChooser() {
    setLoadError(null);
    try {
      const api = await loadChooser(appKey);
      api.choose({
        multiselect: true,
        folderselect: false,
        linkType: "direct",
        sizeLimit: DROPBOX_MAX_FILE_BYTES,
        success: (files) => {
          const parsed = parseChooserFiles(files);
          if (parsed.length) onChoose(parsed);
        },
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not open Dropbox.");
    }
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={disabled || !ready}
        onClick={() => void openChooser()}
        className="btn btn-secondary"
      >
        Dropbox
      </button>
      {loadError ? <p className="text-xs text-danger">{loadError}</p> : null}
    </div>
  );
}
