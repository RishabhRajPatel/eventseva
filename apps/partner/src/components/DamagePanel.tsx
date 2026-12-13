// Phase E — the damage and missing-item reports on one booking, on the booking's own screen.
//
// A report is raised where the vendor is standing when they find the problem: looking at a counted
// return. The list screen is the same data read the other way round, across every booking.
import { View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { rupees, type Booking, type DamageReport } from '@eventseva/app-shared';
import { categoryLabel, remainingToReport, reportKindLabel, reportStatusLabel, useBookingDamage } from '../lib/damage';
import { useRental } from '../lib/inventory';
import { c, space } from '../lib/theme';
import { Button } from './Button';
import { Card, CardHeader, Row } from './Card';
import { Pill } from './Chip';
import { Txt } from './Txt';
import { REPORT_TONE } from '../app/damage/index';

export function DamagePanel({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const isRental = booking.bookingType === 'rental';
  const reports = useBookingDamage(booking.id, isRental);
  const rental = useRental(booking.id, isRental);

  if (!isRental || !reports.isSuccess) return null;
  const items = reports.data;
  const lines = rental.data?.lines ?? [];

  /**
   * Is there anything left to report? A report can only describe what the return counted, so until
   * a return has been counted there is nothing to open one against — and once every counted unit is
   * on a report, there is nothing left either.
   */
  const anythingLeft = lines.some(
    (l) => remainingToReport(items, l.id, 'damage', l.damagedQty) > 0 || remainingToReport(items, l.id, 'missing', l.missingQty) > 0,
  );

  if (!items.length && !anythingLeft) return null;

  return (
    <Card testID="damage-panel">
      <CardHeader title={t('damage.title')} />

      {items.length ? (
        items.map((r: DamageReport, i) => (
          <Row key={r.id} first={i === 0} chevron onPress={() => router.push(`/damage/${r.id}`)} testID={`booking-report-${r.id}`}>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size="md" numberOfLines={1}>{r.itemName}</Txt>
              <Txt size="xs" color={c.textMuted}>
                {t('damage.qtyOf', { n: r.qty, kind: reportKindLabel(t, r.kind) })} · {categoryLabel(t, r.category)}
                {r.actualCostPaise !== null ? ` · ${rupees(r.actualCostPaise)}` : ''}
              </Txt>
            </View>
            <Pill label={reportStatusLabel(t, r.status)} tone={REPORT_TONE[r.status]} />
          </Row>
        ))
      ) : (
        <Txt size="sm" color={c.textMuted} testID="damage-panel-none">{t('damage.noneYet')}</Txt>
      )}

      {anythingLeft ? (
        <Button
          kind="secondary"
          icon="alert"
          testID="open-damage-report"
          label={t('damage.report')}
          style={{ marginTop: space.sm }}
          onPress={() => router.push(`/damage/new?bookingId=${booking.id}`)}
        />
      ) : null}
    </Card>
  );
}
