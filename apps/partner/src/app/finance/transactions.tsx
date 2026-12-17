import { memo, useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDateTime, rupees, todayIst, type FinanceTransaction, type TransactionKind } from '@eventseva/app-shared';
import { errorText } from '../../lib/errors';
import { fetchExport, TRANSACTION_KINDS, useReconciliation, useTransactions } from '../../lib/finance';
import { csvFileName, shareCsv } from '../../lib/csvFile';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { ChoiceChip, Pill } from '../../components/Chip';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { Empty, QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';

/** A year back: long enough for a whole wedding season, and the most the server will give. */
const WINDOW_DAYS = 365;

const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/**
 * "Hisaab": every rupee that moved, newest first.
 *
 * One list made of eight ledgers — payments, cash, refunds, payouts, charges, commission, expenses
 * and promotion — rather than a ledger table of this phase's own. A second copy of money that
 * already exists is a second copy that can fall behind.
 */
export default function TransactionsScreen() {
  const { t } = useTranslation();
  const [kind, setKind] = useState<TransactionKind | 'all'>('all');
  const [page, setPage] = useState(1);
  const [sharing, setSharing] = useState(false);
  const to = todayIst();
  const from = useMemo(() => back(WINDOW_DAYS - 1), []);
  const query = useTransactions(from, to, kind, page);
  const checks = useReconciliation();

  const share = async () => {
    setSharing(true);
    try {
      const csv = await fetchExport(from, to, 'transactions', kind === 'all' ? undefined : kind);
      // A real .csv in the app's own cache, handed to the share sheet as a file. It used to go as
      // the *body of a message*, which a year of transactions turns into a wall of text that
      // WhatsApp truncates and no spreadsheet will open.
      await shareCsv(csv, csvFileName('transactions', from, to), t('finance.history.export'));
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setSharing(false);
    }
  };

  const failed = checks.data?.checks.filter((c) => !c.ok) ?? [];

  return (
    <Screen
      back
      scroll={false}
      title={t('finance.history.title')}
      testID="transactions"
      footer={<Button kind="outline" icon="send" testID="export-csv" loading={sharing} label={t('finance.history.export')} onPress={share} />}
    >
      <View style={styles.filters}>
        <FlashList
          horizontal
          data={['all', ...TRANSACTION_KINDS] as const}
          keyExtractor={(k) => k}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
          renderItem={({ item }) => (
            <ChoiceChip
              testID={`kind-${item}`}
              label={item === 'all' ? t('finance.history.all') : t(`finance.history.kind.${item}`)}
              selected={kind === item}
              onPress={() => {
                setKind(item as TransactionKind | 'all');
                setPage(1);
              }}
            />
          )}
        />
      </View>
      <QueryView query={query} padded>
        {(ledger) => (
          <FlashList
            data={ledger.items}
            keyExtractor={(x, i) => `${x.kind}-${x.at}-${i}`}
            contentContainerStyle={styles.list}
            ItemSeparatorComponent={Gap}
            refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} colors={[c.royal]} />}
            ListHeaderComponent={
              /*
               * The reconciliation banner lives here rather than on a screen of its own: a vendor
               * only ever looks at these checks when a number has surprised them, and this is the
               * list they come to in order to find out why.
               */
              failed.length ? (
                <View style={{ paddingBottom: space.md }}>
                  <Notice icon="alert" tone="warning" testID="reconciliation-warning" title={t('finance.history.checksFailed', { count: failed.length })}>
                    {failed.map((f) => f.description).join(' · ')}
                  </Notice>
                </View>
              ) : checks.data ? (
                <View style={{ paddingBottom: space.md }}>
                  <Notice icon="check" tone="success" testID="reconciliation-ok">
                    {t('finance.history.checksOk')}
                  </Notice>
                </View>
              ) : null
            }
            renderItem={({ item }) => <TransactionRow x={item} />}
            ListEmptyComponent={<Empty icon="rupee" title={t('finance.history.empty')} body={t('finance.history.emptyHint')} />}
            ListFooterComponent={
              ledger.hasMore || page > 1 ? (
                <View style={styles.pager}>
                  <Button
                    kind="outline"
                    testID="page-prev"
                    label={t('finance.history.newer')}
                    disabled={page === 1}
                    onPress={() => setPage((p) => Math.max(1, p - 1))}
                  />
                  <Button
                    kind="outline"
                    testID="page-next"
                    label={t('finance.history.older')}
                    disabled={!ledger.hasMore}
                    onPress={() => setPage((p) => p + 1)}
                  />
                </View>
              ) : null
            }
          />
        )}
      </QueryView>
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const TransactionRow = memo(function TransactionRow({ x }: { x: FinanceTransaction }) {
  const { t } = useTranslation();
  const lang = useLang();
  const out = x.direction === 'out';
  return (
    <Card
      onPress={x.bookingId ? () => router.push(`/booking/${x.bookingId}`) : undefined}
      testID={`txn-${x.kind}-${x.at}`}
      style={styles.row}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bold" size="md" numberOfLines={1}>
          {t(`finance.history.kind.${x.kind}`)}
          {x.detail ? ` · ${x.detail}` : ''}
        </Txt>
        <Txt size="sm" color={c.textMuted} numberOfLines={1}>
          {formatDateTime(x.at, lang)}
        </Txt>
      </View>
      <View style={{ alignItems: 'flex-end', gap: space.xs }}>
        <Txt variant="bold" size="md" color={out ? c.danger : undefined}>
          {out ? '−' : '+'}
          {rupees(x.amountPaise)}
        </Txt>
        <Pill label={x.status} tone={out ? 'warning' : 'success'} />
      </View>
    </Card>
  );
});

const styles = StyleSheet.create({
  filters: { paddingBottom: space.sm },
  filterRow: { paddingHorizontal: space.xl, gap: space.sm },
  list: { paddingHorizontal: space.xl, paddingTop: space.sm, paddingBottom: space.xxxl },
  gap: { height: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  pager: { flexDirection: 'row', gap: space.md, paddingTop: space.lg },
});
