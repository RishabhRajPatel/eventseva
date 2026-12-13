import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DamageCategory, DamageReport, ReportKind } from '@eventseva/app-shared';
import { api } from '../../lib/api';
import { errorText } from '../../lib/errors';
import {
  categoryLabel, checkReport, DAMAGE_CATEGORIES, invalidateDamage, MISSING_CATEGORIES, remainingToReport,
  reportKindLabel, useBookingDamage,
} from '../../lib/damage';
import { useRental } from '../../lib/inventory';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useEvidencePhotos } from '../../hooks/useEvidencePhotos';
import { Button } from '../../components/Button';
import { Card, CardHeader } from '../../components/Card';
import { ChoiceChip } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { Txt } from '../../components/Txt';

/**
 * Reporting what came back broken, or what did not come back.
 *
 * The one number that matters is the ceiling: a line that was counted with three broken chairs has
 * three to report, less whatever earlier reports already claimed. The server refuses anything above
 * it; this screen shows what is left so a vendor is not told "no" after typing.
 */
export default function NewDamageReportScreen() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { bookingId, lineId: lineParam, kind: kindParam } = useLocalSearchParams<{ bookingId: string; lineId?: string; kind?: ReportKind }>();
  const rental = useRental(bookingId);
  const existing = useBookingDamage(bookingId);

  const [kind, setKind] = useState<ReportKind>(kindParam === 'missing' ? 'missing' : 'damage');
  const [lineId, setLineId] = useState<string | null>(lineParam ?? null);
  const [category, setCategory] = useState<DamageCategory | null>(null);
  const [qtyText, setQtyText] = useState('');
  const [description, setDescription] = useState('');
  const [estimate, setEstimate] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const { photos, uploading, add: addPhotos, full } = useEvidencePhotos();

  const lines = rental.data?.lines ?? [];
  const line = lines.find((l) => l.id === lineId) ?? null;
  const counted = line ? (kind === 'damage' ? line.damagedQty : line.missingQty) : 0;
  const remaining = line ? remainingToReport(existing.data ?? [], line.id, kind, counted) : 0;
  const qty = qtyText.trim() ? Number(qtyText.replace(/\D/g, '')) : null;
  const problem = checkReport(qty, remaining, description);
  const categories = kind === 'damage' ? DAMAGE_CATEGORIES : MISSING_CATEGORIES;

  const save = useMutation({
    mutationFn: () =>
      api.post<DamageReport>(`/v1/partner/bookings/${bookingId}/damage-reports`, {
        lineId,
        kind,
        qty,
        category,
        description: description.trim(),
        ...(estimate.trim() ? { estimatedCostPaise: Number(estimate) * 100 } : {}),
        ...(photos.length ? { photos } : {}),
      }),
    onSuccess: (r) => {
      invalidateDamage(qc, { bookingId });
      toast.success(t('damage.done.open'));
      router.replace(`/damage/${r.id}`);
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  return (
    <Screen
      back
      scroll
      title={t('damage.newTitle')}
      testID="new-damage-report"
      footer={
        <Button
          testID="report-save"
          label={t('damage.openReport')}
          loading={save.isPending}
          disabled={!lineId || !category}
          onPress={() => {
            setSubmitted(true);
            if (!problem) save.mutate();
          }}
        />
      }
    >
      <View style={{ gap: space.lg }}>
        <Segmented
          options={(['damage', 'missing'] as ReportKind[]).map((k) => ({ key: k, label: reportKindLabel(t, k) }))}
          value={kind}
          onChange={(k) => { setKind(k); setCategory(null); setQtyText(''); }}
        />

        {/* Which item. Only lines the return actually counted something against can be reported. */}
        <Card>
          <CardHeader title={t('damage.whichItem')} />
          <View style={styles.chips}>
            {lines.map((l) => {
              const n = kind === 'damage' ? l.damagedQty : l.missingQty;
              return (
                <ChoiceChip
                  key={l.id}
                  testID={`pick-line-${l.id}`}
                  label={`${l.item.name} (${n})`}
                  selected={lineId === l.id}
                  disabled={n <= 0}
                  disabledHint={t('damage.noneCounted')}
                  onPress={() => { setLineId(l.id); setQtyText(''); }}
                />
              );
            })}
          </View>
          {line ? (
            <Notice icon="alert" tone={remaining > 0 ? 'info' : 'warning'} testID="remaining-note">
              {remaining > 0
                ? t('damage.remaining', { n: remaining, counted })
                : t('damage.allReported', { counted })}
            </Notice>
          ) : null}
          {/* What the item was like on the way out — not chargeable, and worth seeing before typing. */}
          {line?.item.condition ? (
            <Txt size="xs" color={c.textMuted} testID="line-before">
              {t('damage.wentOutAs', { condition: t(`inventory.condition.${line.item.condition}`) })}
            </Txt>
          ) : null}
        </Card>

        <Card>
          <CardHeader title={t('damage.whatHappened')} />
          <View style={styles.chips}>
            {categories.map((k) => (
              <ChoiceChip key={k} testID={`pick-category-${k}`} label={categoryLabel(t, k)} selected={category === k} onPress={() => setCategory(k)} />
            ))}
          </View>
          <Field
            testID="report-qty"
            label={t('damage.howMany')}
            value={qtyText}
            onChangeText={(v) => setQtyText(v.replace(/\D/g, ''))}
            keyboardType="number-pad"
            maxLength={6}
            error={submitted && (problem === 'qty' || problem === 'tooMany')
              ? problem === 'tooMany' ? t('damage.tooMany', { n: remaining }) : t('damage.qtyNeeded')
              : null}
          />
          <Field
            testID="report-description"
            label={t('damage.describe')}
            hint={t('damage.describeHint')}
            value={description}
            onChangeText={setDescription}
            multiline
            maxLength={2000}
            error={submitted && problem === 'description' ? t('damage.describeNeeded') : null}
          />
          <Field testID="report-estimate" label={`${t('damage.estimatedCost')} ${t('form.optional')}`} value={estimate}
            onChangeText={(v) => setEstimate(v.replace(/\D/g, ''))} keyboardType="number-pad" prefix="₹" maxLength={8} />
          <Button kind="outline" icon="image" testID="report-photos" loading={uploading} disabled={full}
            label={photos.length ? t('delivery.photosAdded', { count: photos.length }) : t('damage.addPhotos')}
            onPress={() => void addPhotos()} />
        </Card>

        <Notice icon="alert" tone="info" testID="no-auto-blame">{t('damage.noAutoBlame')}</Notice>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
});
