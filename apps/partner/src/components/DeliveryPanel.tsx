// Phase D — the trips planned for one booking, on the booking's own screen: what is already
// arranged, and the way to arrange the next one.
//
// Deliveries are planned per booking because that is where the vendor is standing when they decide
// to send a lorry. The schedule screen is the same data read the other way round, by the day.
import { View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { Booking, DeliveryRun } from '@eventseva/app-shared';
import { isLive, runKindLabel, runStatusLabel, useBookingDeliveries, windowLabel } from '../lib/delivery';
import { c, space } from '../lib/theme';
import { useLang } from '../hooks/useLang';
import { Button } from './Button';
import { Card, CardHeader, Row } from './Card';
import { Pill } from './Chip';
import { Txt } from './Txt';
import { STATUS_TONE } from '../app/deliveries/index';

export function DeliveryPanel({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const lang = useLang();
  const query = useBookingDeliveries(booking.id, booking.bookingType === 'rental');
  const runs = query.data ?? [];

  // Nothing to plan until the booking is actually on. A cancelled booking's trips are history.
  const canPlan = booking.status === 'confirmed';
  if (!query.isSuccess && !runs.length) return null;

  /**
   * One live trip of each kind per booking — the same rule the database holds with a unique index.
   * A failed or cancelled trip steps out of the way, which is what makes a retry possible.
   */
  const liveKinds = new Set(runs.filter((r) => isLive(r.status)).map((r) => r.kind));

  return (
    <Card testID="delivery-panel">
      <CardHeader title={t('delivery.title')} />

      {runs.length ? (
        runs.map((run: DeliveryRun, i) => (
          <Row key={run.id} first={i === 0} chevron onPress={() => router.push(`/deliveries/${run.id}`)} testID={`booking-run-${run.id}`}>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size="md">{runKindLabel(t, run.kind)}{run.attempt > 1 ? ` · ${t('delivery.attemptN', { n: run.attempt })}` : ''}</Txt>
              <Txt size="xs" color={c.textMuted}>{windowLabel(run.windowFrom, run.windowTo, lang)}</Txt>
            </View>
            <Pill label={runStatusLabel(t, run.status)} tone={STATUS_TONE[run.status]} />
          </Row>
        ))
      ) : (
        <Txt size="sm" color={c.textMuted} testID="delivery-panel-none">{t('delivery.noneYet')}</Txt>
      )}

      {canPlan ? (
        <View style={{ gap: space.sm, marginTop: space.sm }}>
          {!liveKinds.has('delivery') ? (
            <Button kind="secondary" icon="car" testID="plan-delivery" label={t('delivery.planDelivery')}
              onPress={() => router.push(`/deliveries/new?bookingId=${booking.id}&kind=delivery`)} />
          ) : null}
          {!liveKinds.has('pickup') ? (
            <Button kind="secondary" icon="retry" testID="plan-pickup" label={t('delivery.planPickup')}
              onPress={() => router.push(`/deliveries/new?bookingId=${booking.id}&kind=pickup`)} />
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
