import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, todayIst, type FinanceReceivables } from '@eventseva/app-shared';
import { useReceivables } from '../../lib/finance';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Card, CardHeader, Row } from '../../components/Card';
import { Pill } from '../../components/Chip';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { EmptyInline, QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';

/**
 * "Baaki paisa": money owed in both directions, as it stands right now.
 *
 * Not a date range, because "who still owes me" is a question about today and not about a window.
 * Both directions are on one screen on purpose — a vendor owed ₹40,000 who also owes ₹6,000 in
 * commission is better served by seeing the two together than by a page that only flatters them.
 */
export default function ReceivablesScreen() {
  const { t } = useTranslation();
  const query = useReceivables();
  return (
    <Screen back scroll title={t('finance.owed.title')} testID="receivables" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <QueryView query={query}>{(r) => <Owed r={r} />}</QueryView>
    </Screen>
  );
}

function Owed({ r }: { r: FinanceReceivables }) {
  const { t } = useTranslation();
  const lang = useLang();
  const needsLooking = r.payouts.heldPaise > 0 || r.payouts.failedPaise > 0;
  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.hero}>
        <Txt size="sm" color={c.white}>
          {t('finance.owed.payouts')}
        </Txt>
        <Txt variant="bold" size="hero" color={c.white} testID="owed-payouts" style={{ lineHeight: 40 }}>
          {rupees(r.payouts.totalPaise)}
        </Txt>
        {r.payouts.nextReleaseAt ? (
          <Txt size="sm" color={c.white}>
            {t('finance.owed.nextRelease', { day: formatDay(todayIst(new Date(r.payouts.nextReleaseAt)), lang) })}
          </Txt>
        ) : null}
      </View>

      {r.payouts.count === 0 ? (
        <Card>
          <EmptyInline icon="rupee" text={t('finance.owed.payoutsNone')} />
        </Card>
      ) : (
        <Card testID="payout-breakdown">
          <Row first>
            <Txt size="md">{t('finance.owed.scheduled')}</Txt>
            <Txt size="md">{rupees(r.payouts.scheduledPaise)}</Txt>
          </Row>
          {r.payouts.processingPaise > 0 ? (
            <Row>
              <Txt size="md">{t('finance.owed.processing')}</Txt>
              <Txt size="md">{rupees(r.payouts.processingPaise)}</Txt>
            </Row>
          ) : null}
          {r.payouts.heldPaise > 0 ? (
            <Row>
              <Txt size="md">{t('finance.owed.held')}</Txt>
              <Txt size="md" color={c.danger}>
                {rupees(r.payouts.heldPaise)}
              </Txt>
            </Row>
          ) : null}
          {r.payouts.failedPaise > 0 ? (
            <Row>
              <Txt size="md">{t('finance.owed.failed')}</Txt>
              <Txt size="md" color={c.danger}>
                {rupees(r.payouts.failedPaise)}
              </Txt>
            </Row>
          ) : null}
        </Card>
      )}
      {needsLooking ? <Notice icon="alert" tone="warning" testID="payouts-stuck">{t('finance.owed.heldNote')}</Notice> : null}

      <Card>
        <CardHeader title={t('finance.owed.fromCustomers')} />
        {r.fromCustomers.count === 0 ? (
          <EmptyInline icon="rupee" text={t('finance.owed.customersNone')} />
        ) : (
          <>
            <Row first>
              <Txt variant="bold" size="md">
                {rupees(r.fromCustomers.totalPaise)}
              </Txt>
              <Txt size="sm" color={c.textMuted}>
                {r.fromCustomers.count}
              </Txt>
            </Row>
            {r.fromCustomers.items.map((b) => (
              <Row key={b.id} testID={`owed-${b.id}`} onPress={() => router.push(`/booking/${b.id}`)}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Txt size="md" numberOfLines={1}>
                    {b.eventTitle} · {formatDay(b.day, lang)}
                  </Txt>
                  <Pill label={t(`finance.owed.kind.${b.kind}`)} tone={b.kind === 'collect_at_event' ? 'warning' : 'info'} />
                </View>
                <Txt variant="bold" size="md">
                  {rupees(b.outstandingPaise)}
                </Txt>
              </Row>
            ))}
          </>
        )}
      </Card>
      {/* Why a slot booking stops appearing after its day: nothing in the app records the handover. */}
      {r.fromCustomers.items.some((b) => b.kind === 'collect_at_event') ? (
        <Notice icon="clock">{t('finance.owed.collectNote')}</Notice>
      ) : null}

      {r.commissionDue.amountPaise > 0 ? (
        <Card testID="commission-due">
          <CardHeader title={t('finance.owed.commissionDue')} />
          <Row first>
            <Txt size="md">{t('finance.owed.commissionNote')}</Txt>
            <Txt variant="bold" size="md">
              {rupees(r.commissionDue.amountPaise)}
            </Txt>
          </Row>
        </Card>
      ) : null}

      {r.unagreedCharges.amountPaise > 0 ? (
        <Card testID="unagreed-charges">
          <CardHeader title={t('finance.owed.unagreed')} />
          <Row first>
            <Txt size="md" style={{ flexShrink: 1 }}>
              {t('finance.owed.unagreedNote')}
            </Txt>
            <Txt variant="bold" size="md">
              {rupees(r.unagreedCharges.amountPaise)}
            </Txt>
          </Row>
        </Card>
      ) : null}

      {r.refundsInFlight.amountPaise > 0 ? (
        <Card testID="refunds-in-flight">
          <Row first>
            <Txt size="md">{t('finance.owed.refunding')}</Txt>
            <Txt size="md">{rupees(r.refundsInFlight.amountPaise)}</Txt>
          </Row>
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: c.royal, borderRadius: radius.lg, padding: space.xl, gap: space.xs },
});
