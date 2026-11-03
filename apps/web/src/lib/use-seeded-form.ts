'use client';

// An editable form whose starting values come from the server.
//
// The obvious way is an effect — "when the data arrives, setState the form" — but that renders
// once with nothing, then again with the values, and React's compiler rules reject it for good
// reason: it is a cascade, and it quietly fights the vendor if the data reloads while they type.
//
// This is React's own answer instead: adjust state during render when the thing it was derived
// from changes. React throws the in-progress render away and immediately re-runs the component
// with the new state, before touching the DOM — so the vendor only ever sees the filled-in form.
//
// `key` identifies what the form was seeded from: a service id, or `'new'` for a blank one. While
// it is null the data has not arrived and the form stays null.
import { useState, type Dispatch, type SetStateAction } from 'react';

export function useSeededForm<F>(key: string | null, seed: () => F): [F | null, Dispatch<SetStateAction<F | null>>] {
  const [state, setState] = useState<{ key: string | null; form: F | null }>({ key: null, form: null });

  let current = state;
  if (key !== null && state.key !== key) {
    current = { key, form: seed() };
    setState(current);
  }

  // Setting the form keeps the key, so a later reload of the same thing does not wipe an edit
  // in progress; only a different key re-seeds.
  const setForm: Dispatch<SetStateAction<F | null>> = (update) =>
    setState((s) => ({ key: s.key, form: typeof update === 'function' ? (update as (prev: F | null) => F | null)(s.form) : update }));

  return [current.form, setForm];
}
