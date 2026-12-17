import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, todayIst, type VendorAnalytics } from '@eventseva/app-shared';
import { useAnalytics } from '../lib/queries';
import { c, radius, space } from '../lib/theme';
import { useLang } from '../hooks/useLang';
import { Card, CardHeader, Row } from '../components/Card';
import { Notice } from '../components/Notice';
import { Screen } from '../components/Screen';
import { Segmented } from '../components/Segmented';
import { EmptyInline, QueryView } from '../components/States';
import { Txt } from '../components/Txt';

const WINDOWS = ['7', '30', '90'] as const;
type Window = (typeof WINDOWS)[number];

const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** "Report": who looked, who asked, who booked, over the last week, month or quarter. */
export default function AnalyticsScreen() {
  const { t } = useTranslation();
  const [days, setDays] = useState<Window>('30');
  const to = todayIst();
  const from = useMemo(() => back(Number(days) - 1), [days]);
  const query = useAnalytics(from, to);

  return (
    <Screen back scroll title={t('analytics.title')} testID="analytics" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <View style={{ paddingBottom: space.lg }}>
        <Segmented options={WINDOWS.map((k) => ({ key: k, label: t('analytics.lastDays', { n: Number(k) }) }))} value={days} onChange={setDays} />
      </View>
      <QueryView query={query}>{(a) => <Report a={a} />}</QueryView>
    </Screen>
  );
}

function Report({ a }: { a: VendorAnalytics }) {
  const { t } = useTranslation();
  const lang = useLang();
  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.hero}>
        <Txt size="sm" color={c.white}>
          {t('analytics.views')}
        </Txt>
        <Txt variant="bold" size="hero" color={c.white} testID="analytics-views" style={{ lineHeight: 40 }}>
          {a.views.views}
        </Txt>
        <Txt size="sm" color={c.white}>
          {t('analytics.viewerDays', { count: a.views.viewerDays })}
        </Txt>
      </View>

      <View style={styles.tiles}>
        <View style={[styles.tile, { backgroundColor: c.peach }]}>
          <Txt variant="bold" size="xl" color={c.onWarning}>
            {a.enquiries}
          </Txt>
          <Txt size="sm" color={c.onWarning}>
            {t('analytics.enquiries')}
          </Txt>
        </View>
        <View style={[styles.tile, { backgroundColor: c.mint }]}>
          <Txt variant="bold" size="xl" color={c.onSuccess}>
            {a.bookings.made}
          </Txt>
          <Txt size="sm" color={c.onSuccess}>
            {t('analytics.bookings')}
          </Txt>
        </View>
      </View>

      <DailyBars a={a} />

      <Card>
        <CardHeader title={t('analytics.funnelTitle')} />
        <Row first>
          <Txt size="md">{t('analytics.funnelViewers')}</Txt>
          <Txt variant="bold" size="md">
            {a.funnel.viewerDays}
          </Txt>
        </Row>
        <Row>
          <Txt size="md">{t('analytics.funnelEnquiries')}</Txt>
          <Txt size="md">{a.funnel.enquiryPercent === null ? '—' : t('analytics.ofTheAbove', { n: a.funnel.enquiries, percent: a.funnel.enquiryPercent })}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('analytics.funnelBookings')}</Txt>
          <Txt size="md">{a.funnel.bookingPercent === null ? '—' : t('analytics.ofTheAbove', { n: a.funnel.bookings, percent: a.funnel.bookingPercent })}</Txt>
        </Row>
      </Card>

      <Card>
        <CardHeader title={t('analytics.moneyTitle')} />
        <Row first>
          <Txt size="md">{t('analytics.payout')}</Txt>
          <Txt variant="bold" size="md" testID="analytics-payout">
            {rupees(a.payoutPaise)}
          </Txt>
        </Row>
        <Row>
          <Txt size="sm" color={c.textMuted}>
            {t('analytics.gross')}
          </Txt>
          <Txt size="sm" color={c.textMuted}>
            {rupees(a.grossPaise)}
          </Txt>
        </Row>
      </Card>
      {/* The earnings page counts by event day, because that is when a payout falls due. This page
          counts by the day the booking was made. Both are right; saying so stops the vendor
          wondering which of their own screens is lying to them. */}
      <Notice icon="clock">{t('analytics.moneyBasis')}</Notice>

      <Card>
        <CardHeader title={t('analytics.topServices')} />
        {a.topServices.length === 0 ? (
          <EmptyInline icon="dashboard" text={t('analytics.noServices')} />
        ) : (
          a.topServices.map((s, i) => (
            <Row key={s.id} first={i === 0} testID={`analytics-service-${s.id}`}>
              <Txt size="md" numberOfLines={1} style={{ flexShrink: 1 }}>
                {s.title}
              </Txt>
              <Txt size="md">{t('analytics.serviceLine', { n: s.bookings, amount: rupees(s.payoutPaise) })}</Txt>
            </Row>
          ))
        )}
      </Card>

      <Txt size="sm" color={c.textMuted}>
        {t('analytics.range', { from: formatDay(a.from, lang), to: formatDay(a.to, lang) })}
      </Txt>
    </View>
  );
}

/**
 * Views per day, as bars. Drawn with plain views rather than a charting library: it is one series
 * of small numbers, and the app ships to phones on slow connections.
 */
function DailyBars({ a }: { a: VendorAnalytics }) {
  const { t } = useTranslation();
  const lang = useLang();
  const peak = Math.max(1, ...a.daily.map((d) => d.views));
  const busiest = a.daily.reduce((best, d) => (d.views > best.views ? d : best), a.daily[0]);
  return (
    <Card>
      <CardHeader title={t('analytics.perDay')} />
      <View style={styles.bars} accessibilityLabel={t('analytics.perDay')}>
        {a.daily.map((d) => (
          <View key={d.day} style={styles.barSlot}>
            <View style={[styles.bar, { height: Math.max(2, Math.round((d.views / peak) * 72)) }]} />
          </View>
        ))}
      </View>
      <Txt size="sm" color={c.textMuted}>
        {busiest && busiest.views > 0
          ? t('analytics.busiest', { day: formatDay(busiest.day, lang), n: busiest.views })
          : t('analytics.noViews')}
      </Txt>
    </Card>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: c.royal, borderRadius: radius.lg, padding: space.xl, gap: space.xs },
  tiles: { flexDirection: 'row', gap: space.md },
  tile: { flex: 1, borderRadius: radius.lg, padding: 14, gap: 2 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 72, paddingVertical: space.sm },
  barSlot: { flex: 1, justifyContent: 'flex-end' },
  bar: { backgroundColor: c.royal, borderRadius: 2 },
});
