"use client";

/**
 * Talks to the upload worker (uploadWorker.ts). Each call says whether it ran there: when a worker
 * cannot start (an old browser, a blocked script), callers do the same work on the page as before.
 */

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (hashed: number, total: number) => void };

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    if (typeof Worker === "undefined") throw new Error("no workers");
    worker = new Worker(new URL("./uploadWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ id: number; ok?: boolean; value?: unknown; error?: string; progress?: [number, number] }>) => {
      const message = event.data;
      const job = pending.get(message.id);
      if (!job) return;
      if (message.progress) {
        job.onProgress?.(message.progress[0], message.progress[1]);
        return;
      }
      pending.delete(message.id);
      if (message.ok) job.resolve(message.value);
      else job.reject(new Error(message.error ?? "failed"));
    };
    worker.onerror = () => {
      // The worker could not load: every waiting call (and later ones) runs on the page.
      for (const job of pending.values()) job.reject(new Error("worker unavailable"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

function ask<T>(kind: "hash" | "reduce", file: File, onProgress?: (hashed: number, total: number) => void): Promise<T> | null {
  const target = getWorker();
  if (!target) return null;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onProgress });
    target.postMessage({ id, kind, file });
  });
}

/** The file's SHA-256 from the worker, or null when the worker is not available. */
export async function hashInWorker(file: File, onProgress?: (hashed: number, total: number) => void): Promise<string | null> {
  const job = ask<string>("hash", file, onProgress);
  if (!job) return null;
  try {
    return await job;
  } catch {
    return null;
  }
}

/**
 * The reduced copy from the worker: `{ ran: true, value }` (value null when the photo could not be
 * made small enough, as on the page), or `{ ran: false }` when the worker could not do it.
 */
export async function reduceInWorker<T>(file: File): Promise<{ ran: true; value: T | null } | { ran: false }> {
  if (typeof OffscreenCanvas === "undefined") return { ran: false };
  const job = ask<T | null>("reduce", file);
  if (!job) return { ran: false };
  try {
    return { ran: true, value: await job };
  } catch {
    return { ran: false };
  }
}
