'use client';

// Reading something from the API for the dashboard. Every page needs the same four things — the
// answer, whether it is still coming, what went wrong, and a way to ask again after a change — so
// they are here once rather than as an effect in each of them.
//
// The answer is kept with the request it belongs to, so switching to another month or another
// service shows "loading" rather than the previous one's data for a frame.
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from './api';
import { partnerApi } from './partner-api';

type Query = Record<string, string | number | boolean | undefined | null>;

interface State<T> {
  key: string;
  data: T | null;
  error: string | null;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** Ask again — after accepting a booking, saving a service, blocking a day. */
  reload: () => void;
}

export function usePartner<T>(path: string | null, query?: Query): Loaded<T> {
  // The query is part of the identity of the request, not a dependency to chase separately.
  const key = path === null ? '' : `${path}?${JSON.stringify(query ?? {})}`;
  const [round, setRound] = useState(0);
  const [state, setState] = useState<State<T> | null>(null);

  useEffect(() => {
    if (!path) return;
    let live = true;
    void (async () => {
      try {
        const data = await partnerApi.get<T>(path, query);
        if (live) setState({ key, data, error: null });
      } catch (e) {
        if (live) setState({ key, data: null, error: errorMessage(e) });
      }
    })();
    return () => {
      live = false;
    };
    // `key` stands for `path` and `query` together; `round` is what a reload bumps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);

  const current = state?.key === key ? state : null;
  const reload = useCallback(() => setRound((n) => n + 1), []);

  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!path && !current, reload };
}
