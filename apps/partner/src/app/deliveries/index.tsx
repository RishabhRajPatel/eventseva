import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { todayIst, type DeliveryRun, type RunStatus } from '@eventseva/app-shared';
import { isOverdue, runKindLabel, runStatusLabel, useDeliveries, windowLabel } from '../../lib/delivery';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Pill, type Tone } from '../../components/Chip';
import { Icon } from '../../components/Icon';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { Empty, ErrorState, Loading, Offline } from '../../components/States';
import { Txt } from '../../components/Txt';

/**
 * Which part of the schedule is being read. These are **server filters**, not a list the phone
 * slices up: a vendor with four hundred trips behind them must not download all of them to show
 * today's six.
 */
const WHEN = ['today', 'upcoming', 'done'] as const;
type When = (typeof WHEN)[number];

/** A day in IST, as the half-open window the server filters on. */
function range(when: When): { from?: string; to?: string; status?: RunStatus } {
  const startOfToday = new Date(`${todayIst()}T00:00:00+05:30`);
  const endOfToday = new Date(startOfToday.getTime() + 86_400_000);
  if (when === 'today') return { from: startOfToday.toISOString(), to: endOfToday.toISOString() };
  if (when === 'upcoming') return { from: endOfToday.toISOString() };
  return { status: 'delivered' };
}

export const STATUS_TONE: Record<RunStatus, Tone> = {
  scheduled: 'neutral',
  assigned: 'info',
  dispatched: 'info',
  out_for_delivery: 'warning',
  delivered: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

/** "Deliveries": the vendor's lorries — what is going out today, what is planned, what is finished. */
export default function DeliveriesScreen() {
  const { t } = useTranslation();
  const [when, setWhen] = useState<When>('today');
  const filters = useMemo(() => range(when), [when]);
  const query = useDeliveries(filters);
  const runs = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <Screen
      back
      scroll
      title={t('delivery.title')}
      subtitle={query.isSuccess ? t('delivery.count', { count: total }) : undefined}
      testID="deliveries"
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
      right={<Button kind="ghost" size="md" icon="profile" label={t('delivery.drivers')} testID="to-drivers" onPress={() => router.push('/drivers')} />}
    >
      <View style={{ paddingBottom: space.lg }}>
        <Segmented
          options={WHEN.map((k) => ({ key: k, label: t(`delivery.when.${k}`) }))}
          value={when}
          onChange={setWhen}
        />
      </View>

      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        query.error && String(query.error).includes('offline') ? <Offline onRetry={() => void query.refetch()} /> : <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !runs.length ? (
        <Empty icon="car" testID="deliveries-empty" title={t(`delivery.empty.${when}`)} body={when === 'today' ? t('delivery.emptyBody') : undefined} />
      ) : (
        <View style={{ gap: space.md }}>
          {runs.map((r) => <RunCard key={r.id} run={r} />)}
          {query.hasNextPage ? (
            <Button kind="secondary" testID="deliveries-more" label={t('delivery.showMore')} loading={query.isFetchingNextPage} onPress={() => void query.fetchNextPage()} />
          ) : null}
        </View>
      )}
    </Screen>
  );
}

function RunCard({ run }: { run: DeliveryRun }) {
  const { t } = useTranslation();
  const lang = useLang();
  const late = isOverdue(run);

  return (
    <Card testID={`run-${run.id}`} onPress={() => router.push(`/deliveries/${run.id}`)} style={late ? styles.late : undefined}>
      <View style={styles.head}>
        <View style={styles.kind}>
          <Icon name={run.kind === 'pickup' ? 'retry' : 'car'} size={18} color={c.royal} />
          <Txt variant="bold" size="md">{runKindLabel(t, run.kind)}</Txt>
          {run.attempt > 1 ? <Txt size="xs" color={c.textMuted}>{t('delivery.attemptN', { n: run.attempt })}</Txt> : null}
        </View>
        <Pill label={runStatusLabel(t, run.status)} tone={STATUS_TONE[run.status]} testID={`run-status-${run.id}`} />
      </View>

      <Txt size="sm" color={late ? c.onDanger : c.text} testID={`run-window-${run.id}`}>
        {windowLabel(run.windowFrom, run.windowTo, lang)}
        {late ? ` · ${t('delivery.overdue')}` : ''}
      </Txt>

      <Txt size="sm" color={c.textMuted} numberOfLines={2}>{run.address}</Txt>

      <View style={styles.foot}>
        <Txt size="xs" color={c.textMuted}>{run.customerName ?? ''}</Txt>
        <Txt size="xs" color={run.driver ? c.text : c.onWarning} testID={`run-driver-${run.id}`}>
          {run.driver ? run.driver.name : t('delivery.noDriver')}
        </Txt>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  kind: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginTop: space.xs },
  late: { borderWidth: 1.5, borderColor: c.danger, borderRadius: radius.lg },
});
