// Vendors side by side, with the one column the phone cannot work out for itself: whether each is
// free on the day.
//
// Three states, kept visibly apart, because collapsing them is how a customer ends up turning up to
// a vendor who was never free:
//   available === true   → free
//   available === false  → already booked
//   available === null   → not asked yet (no date chosen) — never shown as free
//
// And a comparison is a look at the diary, never a hold on it. The API says so (`reserved: false`)
// and the screen repeats it where the customer is reading the answer.
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { rupees } from '@eventseva/app-shared';
import type { Slot } from '@eventseva/app-shared';
import { api, type CompareRow } from '../lib/api';
import { compare as compareStore, MAX_COMPARE, useCompare } from '../lib/compare';
import { keys } from '../lib/queryClient';
import { c, radius, space } from '../lib/theme';
import { AppText } from '../components/AppText';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Screen, ScreenHeader } from '../components/Screen';
import { Bone, SkeletonGroup } from '../components/Skeleton';
import { EmptyState, ErrorState, isOffline, OfflineState } from '../components/States';
import { useShortlist } from '../hooks/useShortlist';

const SLOTS: Slot[] = ['full', 'day', 'night'];
const COLUMN = 240;

export default function CompareScreen() {
  const { t } = useTranslation();
  const ids = useCompare();
  const [day, setDay] = useState('');
  const [slot, setSlot] = useState<Slot>('full');

  // Only ask about a date once one has actually been typed in full; a half-typed date would make
  // every vendor look unavailable.
  const askedDay = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;

  const query = useQuery({
    queryKey: keys.compare([...ids], askedDay, slot),
    queryFn: () => api.compareVendors({ ids: [...ids], day: askedDay, slot: askedDay ? slot : undefined }),
    enabled: ids.length > 0,
  });

  const checkedAt = useMemo(
    () => (query.data ? new Date(query.data.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''),
    [query.data],
  );

  if (ids.length === 0) {
    return (
      <Screen scroll>
        <ScreenHeader title={t('compare.title')} />
        <EmptyState
          icon="searchEmpty"
          title={t('compare.empty')}
          body={t('compare.emptyBody', { max: MAX_COMPARE })}
          actions={<Button label={t('compare.add')} onPress={() => router.navigate('/search')} />}
        />
      </Screen>
    );
  }

  let body;
  if (query.isPending) {
    body = (
      <SkeletonGroup>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {ids.map((id) => <Bone key={id} width={COLUMN} height={320} round={radius.lg} />)}
        </View>
      </SkeletonGroup>
    );
  } else if (query.error) {
    body = isOffline(query.error)
      ? <OfflineState onRetry={() => void query.refetch()} />
      : <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  } else if (query.data) {
    body = (
      <>
        {/* Horizontal, because a comparison is read across rather than down. */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.columns}>
          {query.data.items.map((v) => <VendorColumn key={v.id} vendor={v} />)}
        </ScrollView>

        <View style={styles.footnotes}>
          <AppText size="xs" color={c.textMuted}>{t('compare.checkedAt', { time: checkedAt })}</AppText>
          {/* The API returns `reserved: false`; this is that promise in words. */}
          <AppText size="xs" color={c.textMuted}>{t('compare.notReserved')}</AppText>
          {query.data.missing.length > 0 && (
            <AppText size="xs" color={c.warningText}>
              {t('compare.missing', { count: query.data.missing.length })}
            </AppText>
          )}
        </View>
      </>
    );
  }

  return (
    <Screen scroll>
      <ScreenHeader
        title={t('compare.title')}
        right={<Button label={t('common.close')} variant="ghost" size="md" onPress={() => compareStore.clear()} />}
      />

      <View style={styles.controls}>
        <AppText size="sm" color={c.textMuted}>{t('compare.pickDate')}</AppText>
        <View style={{ flexDirection: 'row', gap: space.xs, alignItems: 'center', flexWrap: 'wrap' }}>
          <DateBox value={day} onChange={setDay} />
          {SLOTS.map((s) => (
            <Button
              key={s}
              size="md"
              label={t(s === 'full' ? 'compare.slotFull' : s === 'day' ? 'compare.slotDay' : 'compare.slotNight')}
              variant={slot === s ? 'primary' : 'outline'}
              onPress={() => setSlot(s)}
            />
          ))}
        </View>
      </View>

      {body}
    </Screen>
  );
}

/** A plain typed date: the comparison is a quick check, not a booking form. */
function DateBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.dateBox}>
      <Icon name="calendar" size={16} color={c.textMuted} />
      <AppText size="sm" color={value ? c.text : c.textMuted}>{value || 'YYYY-MM-DD'}</AppText>
      <Button
        label={value ? t('common.undo') : t('compare.pickDate')}
        variant="ghost"
        size="md"
        onPress={() => onChange(value ? '' : new Date(Date.now() + 86_400_000 * 30).toISOString().slice(0, 10))}
      />
    </View>
  );
}

function VendorColumn({ vendor }: { vendor: CompareRow }) {
  const { t } = useTranslation();
  const { isSaved, toggle } = useShortlist();
  const saved = isSaved(vendor.id);

  return (
    <View style={styles.column}>
      <View style={{ gap: 2 }}>
        <AppText variant="bold" size="md" numberOfLines={2}>{vendor.businessName}</AppText>
        <AppText size="xs" color={c.textMuted}>
          {vendor.categoryName}{vendor.area ? ` · ${vendor.area}` : ''}
        </AppText>
        {vendor.verified && (
          <View style={styles.inline}>
            <Icon name="checkCircle" size={12} color={c.successText} />
            <AppText size="xs" color={c.successText}>{t('compare.verified')}</AppText>
          </View>
        )}
      </View>

      <Availability value={vendor.available} />

      <Field label={t('compare.price')} value={vendor.fromPaise === null ? '—' : rupees(vendor.fromPaise)} />
      <Field
        label={t('compare.rating')}
        value={vendor.ratingCount > 0 ? `${Number(vendor.ratingAvg ?? 0).toFixed(1)} (${vendor.ratingCount})` : t('compare.noRating')}
      />
      <Field label={t('compare.services')} value={String(vendor.serviceCount)} />
      <Field label={t('compare.rentalItems')} value={String(vendor.rentalItemCount)} />
      <Field label={t('compare.photos')} value={String(vendor.photoCount)} />
      {vendor.distanceKm !== null && <Field label="" value={t('compare.distance', { km: vendor.distanceKm })} />}

      <View style={{ gap: space.xs, marginTop: space.sm }}>
        {/* The existing shortlist, not a second favourites system. */}
        <Button
          label={saved ? t('saved.removed') : t('inspiration.save')}
          variant={saved ? 'secondary' : 'outline'}
          size="md"
          icon="heart"
          onPress={() => toggle(vendor.id)}
        />
        <Button label={t('compare.remove')} variant="ghost" size="md" onPress={() => compareStore.remove(vendor.id)} />
      </View>
    </View>
  );
}

/** Three states, three different looks. `null` must never read as "free". */
function Availability({ value }: { value: boolean | null }) {
  const { t } = useTranslation();
  const tone = value === null ? c.textMuted : value ? c.successText : c.warningText;
  const label = value === null ? t('compare.unknown') : value ? t('compare.available') : t('compare.unavailable');
  const icon = value === null ? 'help' : value ? 'checkCircle' : 'close';
  return (
    <View style={[styles.availability, { borderColor: tone }]}>
      <Icon name={icon} size={14} color={tone} />
      <AppText size="sm" color={tone}>{label}</AppText>
    </View>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      {label ? <AppText size="xs" color={c.textMuted}>{label}</AppText> : null}
      <AppText size="sm">{value}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  controls: { gap: space.xs, marginBottom: space.md },
  dateBox: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    borderWidth: 1, borderColor: c.outline, borderRadius: radius.md, paddingHorizontal: space.sm,
  },
  columns: { gap: space.sm, paddingBottom: space.sm },
  column: {
    width: COLUMN, gap: space.xs,
    backgroundColor: c.surface, borderRadius: radius.lg, padding: space.md,
  },
  availability: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    borderWidth: 1, borderRadius: radius.sm, paddingVertical: 6, paddingHorizontal: space.sm,
    marginVertical: space.xs,
  },
  field: { gap: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  footnotes: { gap: 2, marginTop: space.sm },
});
