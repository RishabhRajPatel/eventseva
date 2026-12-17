import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, todayIst, type FinancePeriod, type FinanceSummary } from '@eventseva/app-shared';
import { periodBars, useFinanceSummary } from '../../lib/finance';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { LinkButton } from '../../components/Button';
import { Card, CardHeader, Row } from '../../components/Card';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { EmptyInline, QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';

const WINDOWS = ['30', '90', '365'] as const;
type Window = (typeof WINDOWS)[number];
const GRAINS = ['daily', 'weekly', 'monthly'] as const;
type Grain = (typeof GRAINS)[number];

const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/**
 * "Nafa-nuqsan": what was booked, what actually arrived, what it cost, and what is left.
 *
 * Nothing on this screen is worked out here. Every figure below — including the profit and the
 * margin — is the number the server sent, because a profit computed twice is a profit that can
 * disagree with itself and the vendor has no way to tell which half is lying.
 */
export default function FinanceScreen() {
  const { t } = useTranslation();
  const [days, setDays] = useState<Window>('30');
  const to = todayIst();
  const from = useMemo(() => back(Number(days) - 1), [days]);
  const query = useFinanceSummary(from, to);

  return (
    <Screen back scroll title={t('finance.title')} testID="finance" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <View style={{ paddingBottom: space.lg }}>
        <Segmented
          options={WINDOWS.map((k) => ({ key: k, label: k === '365' ? t('finance.lastYear') : t('finance.lastDays', { n: Number(k) }) }))}
          value={days}
          onChange={setDays}
        />
      </View>
      <QueryView query={query}>{(s) => <Report s={s} />}</QueryView>
    </Screen>
  );
}

function Report({ s }: { s: FinanceSummary }) {
  const { t } = useTranslation();
  const lang = useLang();
  const loss = s.profit.netProfitPaise < 0;
  return (
    <View style={{ gap: space.lg }}>
      {/* The headline is the profit, and a loss says so in words rather than with a minus sign a
          thumb can cover. */}
      <View style={[styles.hero, loss && styles.heroLoss]}>
        <Txt size="sm" color={c.white}>
          {t(loss ? 'finance.loss' : 'finance.profit')}
        </Txt>
        <Txt variant="bold" size="hero" color={c.white} testID="finance-profit" style={{ lineHeight: 40 }}>
          {rupees(Math.abs(s.profit.netProfitPaise))}
        </Txt>
        <Txt size="sm" color={c.white}>
          {s.profit.marginPercent === null ? t('finance.noMargin') : t('finance.margin', { percent: s.profit.marginPercent })}
        </Txt>
      </View>

      <View style={styles.tiles}>
        <View style={[styles.tile, { backgroundColor: c.mint }]}>
          <Txt variant="bold" size="xl" color={c.onSuccess} testID="finance-in">
            {rupees(s.income.netRevenuePaise)}
          </Txt>
          <Txt size="sm" color={c.onSuccess}>
            {t('finance.moneyIn')}
          </Txt>
        </View>
        <View style={[styles.tile, { backgroundColor: c.peach }]}>
          <Txt variant="bold" size="xl" color={c.onWarning} testID="finance-out">
            {rupees(s.expenses.totalPaise)}
          </Txt>
          <Txt size="sm" color={c.onWarning}>
            {t('finance.moneyOut')}
          </Txt>
        </View>
      </View>

      <PeriodBars s={s} />

      {/*
        The distinction the whole screen turns on: what was *earned* this window, and how much of
        it has actually arrived. A vendor whose profit looks healthy and whose bank account does not
        is looking at the gap between these two numbers.
      */}
      <Card testID="finance-collected">
        <CardHeader title={t('finance.collectedTitle')} />
        <Row first>
          <Txt size="md">{t('finance.bookedValue')}</Txt>
          <Txt size="md">{rupees(s.booked.grossValuePaise)}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('finance.capturedOnline')}</Txt>
          <Txt size="md">{rupees(s.collected.onlinePaise)}</Txt>
        </Row>
        {s.collected.cashPaise > 0 ? (
          <Row>
            <Txt size="md">{t('finance.cashTaken')}</Txt>
            <Txt size="md">{rupees(s.collected.cashPaise)}</Txt>
          </Row>
        ) : null}
        {s.collected.couponFundedPaise > 0 ? (
          <Row>
            <Txt size="sm" color={c.textMuted}>
              {t('finance.couponFunded')}
            </Txt>
            <Txt size="sm" color={c.textMuted}>
              {rupees(s.collected.couponFundedPaise)}
            </Txt>
          </Row>
        ) : null}
        {s.collected.refundedPaise > 0 ? (
          <Row>
            <Txt size="md">{t('finance.refundedOut')}</Txt>
            <Txt size="md" color={c.danger}>
              −{rupees(s.collected.refundedPaise)}
            </Txt>
          </Row>
        ) : null}
        <Row>
          <Txt variant="bold" size="md">
            {t('finance.netCollected')}
          </Txt>
          <Txt variant="bold" size="md" testID="finance-collected-net">
            {rupees(s.collected.netCollectedPaise)}
          </Txt>
        </Row>
        <Txt size="xs" color={c.textMuted} style={{ paddingTop: space.sm }}>
          {t('finance.collectedNote')}
        </Txt>
      </Card>

      <Card>
        <CardHeader title={t('finance.incomeTitle')} />
        <Row first>
          <Txt size="md">{t('finance.serviceRevenue')}</Txt>
          <Txt size="md">{rupees(s.income.serviceRevenuePaise)}</Txt>
        </Row>
        {s.income.extraChargesPaise > 0 ? (
          <Row>
            <Txt size="md">{t('finance.extraCharges')}</Txt>
            <Txt size="md">{rupees(s.income.extraChargesPaise)}</Txt>
          </Row>
        ) : null}
        {s.income.refundsPaise > 0 ? (
          <Row>
            <Txt size="md">{t('finance.refunds')}</Txt>
            <Txt size="md" color={c.danger}>
              −{rupees(s.income.refundsPaise)}
            </Txt>
          </Row>
        ) : null}
        {s.booked.cancelledValuePaise > 0 ? (
          <Row>
            <Txt size="sm" color={c.textMuted}>
              {t('finance.cancelledValue', { n: s.booked.cancelled })}
            </Txt>
            <Txt size="sm" color={c.textMuted}>
              {rupees(s.booked.cancelledValuePaise)}
            </Txt>
          </Row>
        ) : null}
        <Row>
          <Txt variant="bold" size="md">
            {t('finance.netRevenue')}
          </Txt>
          <Txt variant="bold" size="md">
            {rupees(s.income.netRevenuePaise)}
          </Txt>
        </Row>
      </Card>

      <Card>
        <CardHeader
          title={t('finance.expensesTitle')}
          right={<LinkButton testID="open-expense-book" label={t('finance.openBook')} onPress={() => router.push('/finance/expenses')} />}
        />
        {s.expenses.byCategory.length === 0 ? (
          <EmptyInline icon="rupee" text={t('finance.noExpenses')} />
        ) : (
          <>
            {s.expenses.byCategory.map((e, i) => (
              <Row key={e.category} first={i === 0} testID={`expense-cat-${e.category}`}>
                <Txt size="md" color={e.derived ? c.textMuted : undefined} numberOfLines={1} style={{ flexShrink: 1 }}>
                  {t(`finance.category.${e.category}`)}
                </Txt>
                <Txt size="md" color={e.derived ? c.textMuted : undefined}>
                  {rupees(e.amountPaise)}
                </Txt>
              </Row>
            ))}
            <Row>
              <Txt variant="bold" size="md">
                {t('finance.totalOut')}
              </Txt>
              <Txt variant="bold" size="md">
                {rupees(s.expenses.totalPaise)}
              </Txt>
            </Row>
          </>
        )}
      </Card>
      {/* Why three of those rows are greyed out and have no edit button. */}
      <Notice icon="clock">{t('finance.derivedNote')}</Notice>

      {/* STEP 4's metrics, each on the basis its name says, with the rules in one sentence under them. */}
      <Card testID="finance-metrics">
        <CardHeader title={t('finance.metricsTitle')} />
        <Row first>
          <Txt size="md">{t('finance.grossBookingValue')}</Txt>
          <Txt size="md">{rupees(s.profit.grossBookingValuePaise)}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('finance.capturedRevenue')}</Txt>
          <Txt size="md">{rupees(s.profit.capturedRevenuePaise)}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('finance.vendorPayable')}</Txt>
          <Txt size="md">{rupees(s.profit.vendorPayablePaise)}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('finance.category.commission')}</Txt>
          <Txt size="md">{rupees(s.profit.commissionPaise)}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('finance.businessExpenses')}</Txt>
          <Txt size="md">{rupees(s.profit.businessExpensesPaise)}</Txt>
        </Row>
        <Row>
          <Txt variant="bold" size="md" style={{ flexShrink: 1 }}>
            {t('finance.operatingProfit')}
          </Txt>
          <Txt variant="bold" size="md" testID="finance-operating-profit">
            {rupees(s.profit.estimatedOperatingProfitPaise)}
          </Txt>
        </Row>
        <Txt size="xs" color={c.textMuted} style={{ paddingTop: space.sm }}>
          {t('finance.operatingProfitRule')}
        </Txt>
      </Card>

      {s.held.taxCollectedPaise > 0 || s.held.depositsPaise > 0 ? (
        <Card testID="finance-held">
          <CardHeader title={t('finance.heldTitle')} />
          {s.held.taxCollectedPaise > 0 ? (
            <Row first>
              <Txt size="md">{t('finance.taxCollected')}</Txt>
              <Txt size="md">{rupees(s.held.taxCollectedPaise)}</Txt>
            </Row>
          ) : null}
          {s.held.depositsPaise > 0 ? (
            <Row first={s.held.taxCollectedPaise === 0}>
              <Txt size="md">{t('finance.deposits')}</Txt>
              <Txt size="md">{rupees(s.held.depositsPaise)}</Txt>
            </Row>
          ) : null}
          <Txt size="xs" color={c.textMuted} style={{ paddingTop: space.sm }}>
            {t('finance.heldNote')}
          </Txt>
        </Card>
      ) : null}

      <Card onPress={() => router.push('/finance/transactions')} testID="open-transactions" style={styles.link}>
        <Txt variant="bold" size="md">
          {t('finance.openHistory')}
        </Txt>
        <Txt size="md" color={c.textMuted}>
          ›
        </Txt>
      </Card>

      <Card onPress={() => router.push('/finance/receivables')} testID="open-receivables" style={styles.link}>
        <Txt variant="bold" size="md">
          {t('finance.openOwed')}
        </Txt>
        <Txt size="md" color={c.textMuted}>
          ›
        </Txt>
      </Card>

      <Card onPress={() => router.push('/finance/recurring')} testID="open-recurring" style={styles.link}>
        <Txt variant="bold" size="md">
          {t('finance.openRecurring')}
        </Txt>
        <Txt size="md" color={c.textMuted}>
          ›
        </Txt>
      </Card>

      {/* The earnings page and this one agree; the analytics page deliberately does not. Saying so
          stops the vendor wondering which of their own screens is wrong. */}
      <Notice icon="clock">{t('finance.basis')}</Notice>
      <Txt size="sm" color={c.textMuted}>
        {t('finance.range', { from: formatDay(s.from, lang), to: formatDay(s.to, lang) })}
      </Txt>
    </View>
  );
}

/**
 * Profit per day, week or month, as bars. Plain views rather than a charting library, like the
 * analytics page: it is one short series and the app ships to phones on slow connections.
 *
 * A losing period is drawn below the line rather than left out — it is the one the vendor most
 * needs to see.
 */
function PeriodBars({ s }: { s: FinanceSummary }) {
  const { t } = useTranslation();
  const lang = useLang();
  const [grain, setGrain] = useState<Grain>('monthly');
  const rows: Array<FinancePeriod & { label: string }> =
    grain === 'daily'
      ? s.series.daily.map((d) => ({ ...d, label: formatDay(d.day, lang) }))
      : (grain === 'weekly' ? s.series.weekly : s.series.monthly).map((p) => ({ ...p, label: p.period }));
  const bars = periodBars(rows);
  const best = rows.reduce((a, r) => (r.profitPaise > a.profitPaise ? r : a), rows[0]);
  const worst = rows.reduce((a, r) => (r.profitPaise < a.profitPaise ? r : a), rows[0]);
  const anything = rows.some((r) => r.bookedPaise !== 0 || r.expensesPaise !== 0);
  return (
    <Card>
      <CardHeader title={t('finance.perPeriod')} />
      <View style={{ paddingBottom: space.sm }}>
        <Segmented options={GRAINS.map((g) => ({ key: g, label: t(`finance.grain.${g}`) }))} value={grain} onChange={setGrain} />
      </View>
      <View style={styles.bars} accessibilityLabel={t('finance.perPeriod')}>
        {bars.map((b, i) => (
          <View key={`${b.label}-${i}`} style={styles.barSlot} testID={`finance-bar-${b.label}`}>
            <View style={styles.barTop}>{!b.negative ? <View style={[styles.bar, { height: b.height }]} /> : null}</View>
            <View style={styles.axis} />
            <View style={styles.barBottom}>{b.negative ? <View style={[styles.bar, styles.barLoss, { height: b.height }]} /> : null}</View>
          </View>
        ))}
      </View>
      <Txt size="sm" color={c.textMuted} testID="finance-bars-caption">
        {!anything
          ? t('finance.noMonths')
          : worst && worst.profitPaise < 0
            ? t('finance.worstMonth', { month: worst.label, amount: rupees(Math.abs(worst.profitPaise)) })
            : t('finance.bestMonth', { month: best.label, amount: rupees(best.profitPaise) })}
      </Txt>
    </Card>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: c.royal, borderRadius: radius.lg, padding: space.xl, gap: space.xs },
  heroLoss: { backgroundColor: c.danger },
  tiles: { flexDirection: 'row', gap: space.md },
  tile: { flex: 1, borderRadius: radius.lg, padding: 14, gap: 2 },
  bars: { flexDirection: 'row', alignItems: 'stretch', gap: 2, height: 96, paddingVertical: space.sm },
  barSlot: { flex: 1 },
  barTop: { flex: 1, justifyContent: 'flex-end' },
  barBottom: { height: 28 },
  axis: { height: 1, backgroundColor: c.border },
  bar: { backgroundColor: c.royal, borderRadius: 2 },
  barLoss: { backgroundColor: c.danger },
  link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
