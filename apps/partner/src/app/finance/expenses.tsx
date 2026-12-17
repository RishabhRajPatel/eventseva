import { memo, useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, todayIst, type ExpenseCategory, type VendorExpense } from '@eventseva/app-shared';
import { EXPENSE_CATEGORIES, useExpenses } from '../../lib/finance';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button, LinkButton } from '../../components/Button';
import { Card } from '../../components/Card';
import { ChoiceChip, Pill } from '../../components/Chip';
import { Screen } from '../../components/Screen';
import { Empty, QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';

/** A year back: long enough to cover a wedding season, short enough to stay one page of reading. */
const WINDOW_DAYS = 365;

const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** The expense book: what the vendor has spent, newest first, filtered by what it was for. */
export default function ExpenseBookScreen() {
  const { t } = useTranslation();
  const [category, setCategory] = useState<ExpenseCategory | 'all'>('all');
  const to = todayIst();
  const from = useMemo(() => back(WINDOW_DAYS - 1), []);
  const query = useExpenses(from, to, category);

  return (
    <Screen
      back
      scroll={false}
      title={t('finance.expenses.title')}
      testID="expense-book"
      // The costs that write themselves live next door, because a vendor looking at a book with
      // last month's rent typed into it by hand is exactly who needs to know they need not.
      right={<LinkButton testID="open-recurring" label={t('finance.recurring.short')} onPress={() => router.push('/finance/recurring')} />}
      footer={<Button testID="add-expense" icon="plus" label={t('finance.expenses.add')} onPress={() => router.push('/finance/expense')} />}
    >
      <View style={styles.filters}>
        <FlashList
          horizontal
          data={['all', ...EXPENSE_CATEGORIES] as const}
          keyExtractor={(k) => k}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
          renderItem={({ item }) => (
            <ChoiceChip
              testID={`filter-${item}`}
              label={item === 'all' ? t('finance.expenses.all') : t(`finance.category.${item}`)}
              selected={category === item}
              onPress={() => setCategory(item as ExpenseCategory | 'all')}
            />
          )}
        />
      </View>
      <QueryView query={query} padded>
        {(page) => (
          <FlashList
            data={page.items}
            keyExtractor={(e) => e.id}
            contentContainerStyle={styles.list}
            ItemSeparatorComponent={Gap}
            refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} colors={[c.royal]} />}
            ListHeaderComponent={
              page.total > 0 ? (
                <View style={styles.total}>
                  <Txt variant="bold" size="xl" testID="expense-total">
                    {rupees(page.totalPaise)}
                  </Txt>
                  <Txt size="sm" color={c.textMuted}>
                    {t('finance.expenses.total', { n: page.total, amount: rupees(page.totalPaise) })}
                  </Txt>
                </View>
              ) : null
            }
            renderItem={({ item }) => <ExpenseRow e={item} />}
            ListEmptyComponent={<Empty icon="rupee" title={t('finance.expenses.empty')} body={t('finance.expenses.emptyHint')} />}
          />
        )}
      </QueryView>
    </Screen>
  );
}

const Gap = () => <View style={styles.gap} />;

const ExpenseRow = memo(function ExpenseRow({ e }: { e: VendorExpense }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <Card onPress={() => router.push(`/finance/expense?id=${e.id}`)} testID={`expense-${e.id}`} style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bold" size="md" numberOfLines={1}>
          {t(`finance.category.${e.category}`)}
          {e.payee ? ` · ${e.payee}` : ''}
        </Txt>
        <Txt size="sm" color={c.textMuted} numberOfLines={1}>
          {formatDay(e.spentOn, lang)} · {t(`finance.expenses.methods.${e.paymentMethod}`)}
          {e.note ? ` · ${e.note}` : ''}
        </Txt>
      </View>
      <View style={{ alignItems: 'flex-end', gap: space.xs }}>
        <Txt variant="bold" size="md">
          {rupees(e.amountPaise)}
        </Txt>
        {e.bookingId ? <Pill label={t('finance.expenses.jobTag')} tone="info" /> : null}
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
  total: { paddingBottom: space.md, gap: 2, borderRadius: radius.lg },
});
