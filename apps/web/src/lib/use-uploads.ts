'use client';
// Several chosen files upload two at a time, each with its own state (docs/UX.md §6): waiting,
// uploading 45%, done, failed, cancelled. The Partner app has the same queue
// (apps/partner/src/lib/uploadQueue.ts); this is it as a hook, because on the web each screen owns
// its own list rather than a module-level singleton.
//
// Cancelled is deliberately not failed: one is the vendor changing their mind, the other is
// something going wrong, and they do not read the same or offer the same next step.
import { useCallback, useEffect, useRef, useState } from 'react';
import { UploadError, type UploadOptions } from './upload-core';

/** Two at a time: enough to keep a slow link busy without starving any one file of bandwidth. */
export const AT_ONCE = 2;

export type UploadState = 'waiting' | 'uploading' | 'done' | 'failed' | 'cancelled';

export interface UploadItem {
  id: string;
  name: string;
  /** 0…1. The UI shows it as a percentage. */
  progress: number;
  state: UploadState;
  /** Whatever the runner threw, for the screen to translate. Never shown raw (§5). */
  error: unknown;
}

interface Entry<C> extends UploadItem {
  file: File;
  controller: AbortController | null;
  context: C;
}

/**
 * Uploads one file and saves whatever row it belongs to. Throwing marks that one file failed.
 *
 * `context` is whatever the screen passed to `add` alongside the files — which document type this
 * is, which resource it belongs to. It travels with the file so a queued upload still knows what
 * it was for when its turn comes.
 */
export type Runner<C = void> = (file: File, opts: UploadOptions, context: C) => Promise<void>;

let seq = 0;
const nextId = () => `u${++seq}`;

export function useUploads<C = void>(run: Runner<C>, onEachDone?: () => void) {
  const entries = useRef<Entry<C>[]>([]);
  const [items, setItems] = useState<UploadItem[]>([]);
  const alive = useRef(true);
  const runRef = useRef(run);
  const doneRef = useRef(onEachDone);

  // Leaving the page stops the uploads rather than leaving requests running against a dead screen.
  useEffect(() => {
    alive.current = true;
    const current = entries.current;
    return () => {
      alive.current = false;
      current.forEach((e) => e.controller?.abort());
    };
  }, []);

  const publish = useCallback(() => {
    if (!alive.current) return;
    // A copy without the File and the controller: those are the queue's, not the screen's.
    setItems(entries.current.map((e) => ({ id: e.id, name: e.name, progress: e.progress, state: e.state, error: e.error })));
  }, []);

  const patch = useCallback(
    (id: string, change: Partial<Entry<C>>) => {
      const entry = entries.current.find((e) => e.id === id);
      if (!entry) return;
      Object.assign(entry, change);
      publish();
    },
    [publish],
  );

  const pumpRef = useRef<() => void>(() => {});
  const pump = useCallback(() => {
    const running = entries.current.filter((e) => e.state === 'uploading').length;
    const free = Math.max(0, AT_ONCE - running);
    for (const entry of entries.current.filter((e) => e.state === 'waiting').slice(0, free)) {
      const controller = new AbortController();
      Object.assign(entry, { state: 'uploading', progress: 0, error: null, controller });
      publish();
      void runRef.current(
        entry.file,
        { signal: controller.signal, onProgress: (fraction) => patch(entry.id, { progress: fraction }) },
        entry.context,
      )
        .then(
          () => patch(entry.id, { state: 'done', progress: 1, controller: null }),
          (e: unknown) =>
            patch(entry.id, {
              state: e instanceof UploadError && e.code === 'CANCELLED' ? 'cancelled' : 'failed',
              error: e,
              controller: null,
            }),
        )
        .finally(() => {
          doneRef.current?.();
          pumpRef.current();
        });
    }
  }, [patch, publish]);

  // Written after the render, not during it: a screen may hand in a new closure each time, and the
  // queue must call the latest one when a slot frees up.
  useEffect(() => {
    runRef.current = run;
    doneRef.current = onEachDone;
    pumpRef.current = pump;
  });

  /** Queues files. Called again while others are still going, it adds to the same queue. */
  const add = useCallback(
    (files: FileList | File[] | null | undefined, context: C = undefined as C) => {
      const chosen = files ? Array.from(files) : [];
      if (!chosen.length) return;
      entries.current = [
        ...entries.current,
        ...chosen.map((file) => ({ id: nextId(), name: file.name, progress: 0, state: 'waiting' as const, error: null, file, controller: null, context })),
      ];
      publish();
      pump();
    },
    [publish, pump],
  );

  const cancel = useCallback(
    (id: string) => {
      const entry = entries.current.find((e) => e.id === id);
      if (!entry) return;
      // Still queued: it never started, so there is nothing to abort.
      if (entry.state === 'waiting') patch(id, { state: 'cancelled', controller: null });
      else entry.controller?.abort();
    },
    [patch],
  );

  const retry = useCallback(
    (id: string) => {
      patch(id, { state: 'waiting', progress: 0, error: null, controller: null });
      pump();
    },
    [patch, pump],
  );

  /** Takes a finished line off the list. */
  const dismiss = useCallback(
    (id: string) => {
      entries.current = entries.current.filter((e) => e.id !== id);
      publish();
    },
    [publish],
  );

  const clearFinished = useCallback(() => {
    entries.current = entries.current.filter((e) => e.state === 'waiting' || e.state === 'uploading');
    publish();
  }, [publish]);

  const active = items.some((i) => i.state === 'waiting' || i.state === 'uploading');

  return { items, add, cancel, retry, dismiss, clearFinished, active };
}
