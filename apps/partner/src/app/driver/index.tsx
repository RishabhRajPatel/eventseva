import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { DriverTask } from '@eventseva/app-shared';
import { isOverdue, runKindLabel, runStatusLabel, useDriverProfile, useDriverTasks, windowLabel } from '../../lib/delivery';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Pill } from '../../components/Chip';
import { Icon } from '../../components/Icon';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { Empty, Loading, StateView } from '../../components/States';
import { Txt } from '../../components/Txt';
import { STATUS_TONE } from '../deliveries/index';

const TABS = ['todo', 'done'] as const;
type Tab = (typeof TABS)[number];

/**
 * Driver mode: the stops this person has to make, soonest first.
 *
 * Scoped entirely by the server to the runs they are assigned to — this screen asks for "my tasks"
 * and never for a run by id, so there is nothing here that could show another driver's day.
 */
export default function DriverTasksScreen() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('todo');
  const profile = useDriverProfile();
  const query = useDriverTasks(tab === 'done');
  const tasks = query.data?.pages.flatMap((p) => p.items) ?? [];

  if (profile.isPending) return <Screen back title={t('driver.title')} testID="driver-tasks"><Loading /></Screen>;

  // A vendor's own account is not a driver, and that is an ordinary answer rather than an error.
  if (!profile.data?.isDriver) {
    return (
      <Screen back title={t('driver.title')} testID="driver-tasks">
        <StateView icon="profile" title={t('driver.notADriver')} body={t('driver.notADriverBody')} testID="driver-none" />
      </Screen>
    );
  }

  return (
    <Screen
      back
      scroll
      title={t('driver.title')}
      subtitle={profile.data.items.map((i) => i.vendorName).join(' · ')}
      testID="driver-tasks"
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
    >
      <View style={{ paddingBottom: space.lg }}>
        <Segmented options={TABS.map((k) => ({ key: k, label: t(`driver.tab.${k}`) }))} value={tab} onChange={setTab} />
      </View>

      {query.isPending ? (
        <Loading />
      ) : !tasks.length ? (
        <Empty icon="navigate" testID="driver-empty" title={t(`driver.empty.${tab}`)} />
      ) : (
        <View style={{ gap: space.md }}>
          {tasks.map((task) => <TaskCard key={task.id} task={task} />)}
          {query.hasNextPage ? (
            <Button kind="secondary" testID="driver-more" label={t('delivery.showMore')} loading={query.isFetchingNextPage} onPress={() => void query.fetchNextPage()} />
          ) : null}
        </View>
      )}
    </Screen>
  );
}

function TaskCard({ task }: { task: DriverTask }) {
  const { t } = useTranslation();
  const lang = useLang();
  const late = isOverdue(task);

  return (
    <Card testID={`task-${task.id}`} onPress={() => router.push(`/driver/${task.id}`)} style={late ? styles.late : undefined}>
      <View style={styles.head}>
        <View style={styles.kind}>
          <Icon name={task.kind === 'pickup' ? 'retry' : 'car'} size={18} color={c.royal} />
          <Txt variant="bold" size="md">{runKindLabel(t, task.kind)}</Txt>
        </View>
        <Pill label={runStatusLabel(t, task.status)} tone={STATUS_TONE[task.status]} />
      </View>

      <Txt size="sm" color={late ? c.onDanger : c.text} testID={`task-window-${task.id}`}>
        {windowLabel(task.windowFrom, task.windowTo, lang)}
        {late ? ` · ${t('delivery.overdue')}` : ''}
      </Txt>
      <Txt size="sm" color={c.textMuted} numberOfLines={2}>{task.address}</Txt>
      <Txt size="xs" color={c.textMuted}>{task.vendorName}</Txt>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  kind: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  late: { borderWidth: 1.5, borderColor: c.danger, borderRadius: radius.lg },
});
