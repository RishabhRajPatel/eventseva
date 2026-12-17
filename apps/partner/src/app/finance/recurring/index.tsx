import { memo } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, type VendorRecurringExpense } from '@eventseva/app-shared';
import { useRecurring } from '../../../lib/finance';
import { c, space } from '../../../lib/theme';
import { useLang } from '../../../hooks/useLang';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { Pill } from '../../../components/Chip';
import { Notice } from '../../../components/Notice';
import { Screen } from '../../../components/Screen';
import { Empty, QueryView } from '../../../components/States';
import { Txt } from '../../../components/Txt';

/**
 * The costs that come round every month, written down once.
 *
 * What is listed here are *instructions*, not money. On its day the server writes an ordinary
 * expense from each one, and that row is what the book, the profit figure and the export read — so
 * nothing on this screen is a total, and no figure here is added to anything.
 */
export default function RecurringScreen() {
  const { t } = useTranslation();
  const query = useRecurring();

  return (
    <Screen
      back
      scroll={false}
      title={t('finance.recurring.title')}
      testID="recurring-list"
      footer={
        <Button testID="add-recurring" icon="plus" label={t('finance.recurring.add')} onPress={() => router.push('/finance/recurring/form')} />
      }
    >
      <QueryView query={query} padded>
        {(page) => (
          <FlashList
            data={page.items}
            keyExtractor={(r) => r.id}
            contentContainerStyle={styles.list}
            ItemSeparatorComponent={Gap}
            refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} colors={[c.royal]} />}
            renderItem={({ item }) => <RecurringRow r={item} />}
            ListFooterComponent={page.items.length ? <Notice icon="clock">{t('finance.recurring.howItWorks')}</Notice> : null}
            ListEmptyComponent={
              <Empty
                icon="rupee"
                title={t('finance.recurring.empty')}
                body={t('finance.recurring.emptyHint')}
                testID="recurring-empty"
              />
            }
          />
        )}
      </QueryView>
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const RecurringRow = memo(function RecurringRow({ r }: { r: VendorRecurringExpense }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <Card onPress={() => router.push(`/finance/recurring/form?id=${r.id}`)} testID={`recurring-${r.id}`} style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bold" size="md" numberOfLines={1}>
          {t(`finance.category.${r.category}`)}
          {r.payee ? ` · ${r.payee}` : ''}
        </Txt>
        <Txt size="sm" color={c.textMuted} numberOfLines={1}>
          {t('finance.recurring.onDay', { day: r.dayOfMonth })} · {t(`finance.expenses.methods.${r.paymentMethod}`)}
        </Txt>
        {/* What it has actually done, which is the question a schedule cannot answer by itself. */}
        <Txt size="sm" color={c.textMuted} numberOfLines={1}>
          {r.lastWrittenOn
            ? t('finance.recurring.lastWritten', { day: formatDay(r.lastWrittenOn, lang), n: r.writtenCount ?? 0 })
            : t('finance.recurring.notYetWritten')}
        </Txt>
      </View>
      <View style={{ alignItems: 'flex-end', gap: space.xs }}>
        <Txt variant="bold" size="md">
          {rupees(r.amountPaise)}
        </Txt>
        {r.isActive ? null : <Pill label={t('finance.recurring.stopped')} tone="neutral" />}
      </View>
    </Card>
  );
});

const styles = StyleSheet.create({
  list: { paddingHorizontal: space.xl, paddingTop: space.sm, paddingBottom: space.xxxl, gap: space.md },
  gap: { height: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
