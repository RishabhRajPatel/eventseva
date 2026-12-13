import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDateTime, rupees, type DamageReport, type ReportStatus } from '@eventseva/app-shared';
import { categoryLabel, repairLabel, reportKindLabel, reportStatusLabel, useDamageReports } from '../../lib/damage';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Pill, type Tone } from '../../components/Chip';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { Empty, ErrorState, Loading } from '../../components/States';
import { Txt } from '../../components/Txt';

const TABS = ['open_only', 'escalated', 'resolved'] as const;
type Tab = (typeof TABS)[number];

export const REPORT_TONE: Record<ReportStatus, Tone> = {
  open: 'warning',
  under_review: 'info',
  agreed: 'success',
  disputed: 'danger',
  escalated: 'danger',
  resolved: 'success',
  withdrawn: 'neutral',
};

/** "Damage & losses": what came back broken or did not come back, and where each claim has got to. */
export default function DamageListScreen() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('open_only');
  const query = useDamageReports(tab === 'open_only' ? 'open_only' : (tab as ReportStatus));
  const reports = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <Screen
      back
      scroll
      title={t('damage.title')}
      subtitle={query.isSuccess ? t('damage.count', { count: total }) : undefined}
      testID="damage-list"
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
    >
      <View style={{ paddingBottom: space.lg }}>
        <Segmented options={TABS.map((k) => ({ key: k, label: t(`damage.tab.${k}`) }))} value={tab} onChange={setTab} />
      </View>

      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !reports.length ? (
        <Empty icon="alert" testID="damage-empty" title={t(`damage.empty.${tab}`)} body={tab === 'open_only' ? t('damage.emptyBody') : undefined} />
      ) : (
        <View style={{ gap: space.md }}>
          {reports.map((r) => <ReportCard key={r.id} report={r} />)}
          {query.hasNextPage ? (
            <Button kind="secondary" testID="damage-more" label={t('damage.showMore')} loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()} />
          ) : null}
        </View>
      )}
    </Screen>
  );
}

function ReportCard({ report: r }: { report: DamageReport }) {
  const { t } = useTranslation();
  const lang = useLang();

  return (
    <Card testID={`report-${r.id}`} onPress={() => router.push(`/damage/${r.id}`)} style={r.status === 'escalated' ? styles.escalated : undefined}>
      <View style={styles.head}>
        <Txt variant="bold" size="md" style={{ flex: 1 }} numberOfLines={1}>{r.itemName}</Txt>
        <Pill label={reportStatusLabel(t, r.status)} tone={REPORT_TONE[r.status]} testID={`report-status-${r.id}`} />
      </View>

      <Txt size="sm">
        {t('damage.qtyOf', { n: r.qty, kind: reportKindLabel(t, r.kind) })} · {categoryLabel(t, r.category)}
      </Txt>
      <Txt size="sm" color={c.textMuted} numberOfLines={2}>{r.description}</Txt>

      <View style={styles.foot}>
        <Txt size="xs" color={c.textMuted}>
          {r.repairStatus !== 'not_required' ? repairLabel(t, r.repairStatus) : formatDateTime(r.createdAt, lang)}
        </Txt>
        {/* What it is worth, as the server reported it — the phone adds nothing up. */}
        <Txt size="xs" color={c.text} testID={`report-cost-${r.id}`}>
          {r.actualCostPaise !== null ? rupees(r.actualCostPaise) : r.estimatedCostPaise ? t('damage.estimated', { amount: rupees(r.estimatedCostPaise) }) : ''}
        </Txt>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginTop: space.xs },
  escalated: { borderWidth: 1.5, borderColor: c.danger, borderRadius: radius.lg },
});
