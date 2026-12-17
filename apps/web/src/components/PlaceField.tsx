'use client';

// Where a car picks up and drops off. The server prices the trip from the two pins, so an address
// on its own is not enough.
//
// The app turns a typed address into a pin with Android's own geocoder; a browser has no such
// thing, and adding a maps key for it is not worth a dependency on another company. So the website
// offers the two pins it already has a right to: the venue of the event being booked, and — if the
// customer allows it — where they are now. The address they type is sent along with whichever they
// pick, which is what the driver actually reads.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LatLng, Place } from '@eventseva/app-shared';

interface Props {
  label: string;
  value: Place | null;
  onChange: (p: Place | null) => void;
  /** The event's venue, when it has a pin. */
  venue: { address: string | null; location: LatLng } | null;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function PlaceField({ label, value, onChange, venue }: Props) {
  const { t } = useTranslation();
  const [address, setAddress] = useState(value?.address ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const useVenue = () => {
    if (!venue) return;
    const text = address.trim() || venue.address || t('event.venue');
    setAddress(text);
    onChange({ address: text, lat: venue.location.lat, lng: venue.location.lng });
  };

  const useHere = () => {
    if (!navigator.geolocation) return setProblem(t('venue.problems.failed'));
    setBusy(true);
    setProblem(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const text = address.trim() || t('engineBook.currentLocation');
        setAddress(text);
        onChange({ address: text, lat: round(pos.coords.latitude), lng: round(pos.coords.longitude) });
        setBusy(false);
      },
      (err) => {
        setProblem(err.code === err.PERMISSION_DENIED ? t('web.book.locationDenied') : t('web.book.locationFailed'));
        setBusy(false);
      },
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  };

  return (
    <div className="stack" style={{ gap: '0.375rem' }}>
      <label className="field">
        {label}
        <input
          type="text"
          maxLength={300}
          value={address}
          placeholder={t('engineBook.addressPlaceholder')}
          onChange={(e) => {
            setAddress(e.target.value);
            // A new address needs a new pin, or the price would be worked out for the old one.
            if (value && e.target.value.trim() !== value.address) onChange(null);
          }}
        />
      </label>
      <div className="row">
        {venue && (
          <button type="button" className="chip" onClick={useVenue}>
            {t('web.book.useVenue')}
          </button>
        )}
        <button type="button" className="chip" onClick={useHere} disabled={busy}>
          {busy ? t('common.loading') : t('engineBook.useHere')}
        </button>
      </div>
      {value ? (
        <p className="small" style={{ color: 'var(--success-ink)' }}>
          {t('engineBook.placeFound')}
        </p>
      ) : (
        <p className="tiny muted">{t('web.book.needPin')}</p>
      )}
      {problem && (
        <p className="notice notice-error small" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
