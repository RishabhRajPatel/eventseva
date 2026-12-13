// Phase D — "where is my tent?": when it is coming, who is bringing it, and how to reach them.
//
// Everything here comes from the server's customer copy of a run. It deliberately does not carry the
// vendor's roster, the other trips that driver is on, or anything about the yard — and it never
// carries the handover code, which is issued to the customer's own app by its own endpoint and is
// only ever typed in by the driver.
import { Linking, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type Booking, type CustomerDelivery, type RunStatus } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { type StatusTone } from '../lib/booking';
import { c, space } from '../lib/theme';
import { useLanguage } from '../hooks/useLanguage';
import { AppText } from './AppText';
import { Card, Divider, Notice, Pill } from './Bits';
import { Button } from './Button';

export const deliveriesKey = (bookingId: string) => ['deliveries', bookingId] as const;

/** The statuses a trip is still to be done in — the same list the server calls `LIVE`. */
const LIVE: RunStatus[] = ['scheduled', 'assigned', 'dispatched', 'out_for_delivery'];

const TONE: Record<RunStatus, StatusTone> = {
  scheduled: 'lavender',
  assigned: 'lavender',
  dispatched: 'lavender',
  out_for_delivery: 'peach',
  delivered: 'mint',
  failed: 'ink',
  cancelled: 'muted',
};

/** The live trips on a rental booking, and the ones that already happened. */
export function DeliverySection({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: deliveriesKey(booking.id),
    queryFn: () => api.deliveries(booking.id),
    /**
     * A lorry on the road is the one thing on this screen that changes while it is open — so poll
     * while one is, and stop once every trip is finished. A delivered booking that kept asking once
     * a minute would be a request a minute for something that cannot change again.
     */
    refetchInterval: (q) => (q.state.data?.items.some((r) => LIVE.includes(r.status)) ? 60_000 : false),
  });

  const runs = query.data?.items ?? [];
  if (!runs.length) return null;

  return (
    <View testID="delivery-section">
    <Card style={styles.card}>
      <AppText variant="bold" size="md">{t('delivery.title')}</AppText>
      {runs.map((run, i) => (
        <View key={run.id}>
          {i > 0 ? <Divider /> : null}
          <RunRow run={run} />
        </View>
      ))}
    </Card>
    </View>
  );
}

function RunRow({ run }: { run: CustomerDelivery }) {
  const { t } = useTranslation();
  const { lang } = useLanguage();

  return (
    <View style={styles.run} testID={`delivery-${run.id}`}>
      <View style={styles.head}>
        <AppText size="md" variant="bold" style={styles.flex}>{t(`delivery.kind.${run.kind}`)}</AppText>
        <View testID={`delivery-status-${run.id}`}><Pill label={t(`delivery.status.${run.status}`)} tone={TONE[run.status]} /></View>
      </View>

      <AppText size="sm" testID={`delivery-window-${run.id}`}>
        {t('delivery.between', {
          from: formatDateTime(run.windowFrom, lang),
          until: formatDateTime(run.windowTo, lang),
        })}
      </AppText>

      {run.attempt > 1 ? <AppText size="sm" style={styles.muted}>{t('delivery.attemptN', { n: run.attempt })}</AppText> : null}

      {/* On the road: this is the moment the code matters, so the customer is told to have it ready. */}
      {run.status === 'out_for_delivery' ? (
        <View testID={`delivery-otw-${run.id}`}>
          <Notice tone="peach">
            <AppText size="sm">
              {`${run.startedAt ? t('delivery.leftAt', { at: formatDateTime(run.startedAt, lang) }) : t('delivery.onTheWay')} ${t('delivery.haveCodeReady')}`}
            </AppText>
          </Notice>
        </View>
      ) : null}

      {run.failureReason ? (
        <View testID={`delivery-failed-${run.id}`}>
          <Notice tone="danger">
            <AppText size="sm">{t('delivery.failedBecause', { reason: run.failureReason })}</AppText>
          </Notice>
        </View>
      ) : null}

      {run.driver ? (
        <View style={styles.head}>
          <AppText size="sm" style={styles.flex} testID={`delivery-driver-${run.id}`}>
            {t('delivery.driverIs', { name: run.driver.name })}
          </AppText>
          {run.driver.phone ? (
            <Button
              variant="secondary"
              size="md"
              testID={`delivery-call-${run.id}`}
              label={t('delivery.call')}
              onPress={() => void Linking.openURL(`tel:+91${run.driver!.phone}`)}
            />
          ) : null}
        </View>
      ) : null}

      {run.instructions ? <AppText size="sm" style={styles.muted}>{run.instructions}</AppText> : null}
      <AppText size="sm" style={styles.muted} numberOfLines={2}>{run.address}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.sm },
  run: { gap: space.xs, paddingVertical: space.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
  muted: { color: c.textMuted },
});
