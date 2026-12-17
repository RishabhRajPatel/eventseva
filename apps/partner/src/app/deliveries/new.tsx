import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatClock, formatDay, todayIst, type DeliveryRun, type Language, type RunKind } from '@eventseva/app-shared';
import { api } from '../../lib/api';
import { errorText } from '../../lib/errors';
import { checkWindow, invalidateDeliveries, runKindLabel, useDelivery, useDrivers, useResources } from '../../lib/delivery';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { Button } from '../../components/Button';
import { Card, CardHeader } from '../../components/Card';
import { ChoiceChip } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { Txt } from '../../components/Txt';
import { useLang } from '../../hooks/useLang';

/** 06:00 to 23:30 every half hour, India time — the same set the customer app offers. */
const HALF_HOURS = Array.from({ length: 36 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/** Today and the three weeks after it, which is every delivery a tent house schedules by hand. */
const NEXT_DAYS = Array.from({ length: 22 }, (_, i) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

/** "Today" and "Tomorrow" by name, everything after that by date. */
function dayChipLabel(t: (k: string) => string, day: string, lang: Language) {
  if (day === NEXT_DAYS[0]) return t('delivery.today');
  if (day === NEXT_DAYS[1]) return t('delivery.tomorrow');
  return formatDay(day, lang);
}

/** A date box and a time box, kept as text so a half-typed date is not thrown away mid-keystroke. */
const toMoment = (day: string, hhmm: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const d = new Date(`${day}T${hhmm}:00+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Planning a trip, or planning another go at one that failed.
 *
 * A failed run is never edited back to life — `retryOf` posts to `/retry`, which keeps the failed
 * attempt on the record and carries the attempt count forward, so a customer's file shows both the
 * lorry that broke down and the one that arrived.
 */
export default function ScheduleDeliveryScreen() {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const { bookingId, kind: kindParam, retryOf, editOf } = useLocalSearchParams<{
    bookingId: string; kind?: RunKind; retryOf?: string; editOf?: string;
  }>();
  /** Editing an existing trip: the same form, filled in, PATCHing instead of creating. */
  const existing = useDelivery(editOf ?? null);
  const drivers = useDrivers();
  const vehicles = useResources('vehicle');
  const staff = useResources('staff');

  const [kind, setKind] = useState<RunKind>(kindParam === 'pickup' ? 'pickup' : 'delivery');
  const [day, setDay] = useState(todayIst());
  const [from, setFrom] = useState('08:00');
  const [to, setTo] = useState('11:00');
  const [address, setAddress] = useState('');
  const [landmark, setLandmark] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [instructions, setInstructions] = useState('');
  const [driverId, setDriverId] = useState<string | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);

  // Fill the form in once the trip being edited arrives. The window is split back into the three
  // boxes in IST, which is the only time zone a vendor in Prayagraj ever types.
  const loaded = existing.data;
  useEffect(() => {
    if (!loaded) return;
    const parts = (iso: string) => {
      const d = new Date(iso);
      const ist = new Date(d.getTime() + 5.5 * 3_600_000);
      return { day: ist.toISOString().slice(0, 10), time: ist.toISOString().slice(11, 16) };
    };
    const a = parts(loaded.windowFrom);
    setKind(loaded.kind);
    setDay(a.day);
    setFrom(a.time);
    setTo(parts(loaded.windowTo).time);
    setAddress(loaded.address);
    setLandmark(loaded.landmark ?? '');
    setContactName(loaded.contactName ?? '');
    setContactPhone(loaded.contactPhone ?? '');
    setInstructions(loaded.instructions ?? '');
    setDriverId(loaded.driver?.id ?? null);
    setVehicleId(loaded.vehicle?.id ?? null);
    setStaffIds(loaded.staff.map((x) => x.id));
  }, [loaded]);

  const windowFrom = toMoment(day, from);
  const windowTo = toMoment(day, to);
  const windowError = checkWindow(windowFrom, windowTo);
  const addressError = address.trim() && address.trim().length < 5 ? 'short' : null;

  const save = useMutation({
    mutationFn: () => {
      const body = {
          kind,
          windowFrom: windowFrom!.toISOString(),
          windowTo: windowTo!.toISOString(),
          // Left out, the server uses the event's venue address — which is the right answer far more
          // often than anything retyped here.
          ...(address.trim() ? { address: address.trim() } : {}),
          ...(landmark.trim() ? { landmark: landmark.trim() } : {}),
          ...(contactName.trim() ? { contactName: contactName.trim() } : {}),
          ...(contactPhone.trim() ? { contactPhone: contactPhone.trim() } : {}),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          ...(driverId ? { driverId } : {}),
          ...(vehicleId ? { vehicleId } : {}),
          ...(staffIds.length ? { staffIds } : {}),
      };
      // Editing sends every field; the server decides which changes are worth telling the customer
      // about, and only says something when a window or an address actually moved.
      if (editOf) return api.patch<DeliveryRun>(`/v1/partner/deliveries/${editOf}`, { ...body, address: address.trim() || undefined });
      return api.post<DeliveryRun>(
        retryOf ? `/v1/partner/deliveries/${retryOf}/retry` : `/v1/partner/bookings/${bookingId}/deliveries`,
        body,
      );
    },
    onSuccess: (run) => {
      invalidateDeliveries(qc, { runId: run.id, bookingId });
      toast.success(t(editOf ? 'delivery.done.update' : 'delivery.done.schedule'));
      router.replace(`/deliveries/${run.id}`);
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  const blocked = !!windowError || !!addressError;

  return (
    <Screen
      back
      scroll
      title={editOf ? t('delivery.editTitle') : retryOf ? t('delivery.retryTitle') : t('delivery.scheduleTitle')}
      testID="schedule-delivery"
      footer={
        <Button
          testID="schedule-save"
          label={editOf ? t('common.saveChanges') : retryOf ? t('delivery.retry') : t('delivery.schedule')}
          loading={save.isPending}
          onPress={() => {
            setSubmitted(true);
            if (!blocked) save.mutate();
          }}
        />
      }
    >
      <View style={{ gap: space.lg }}>
        {/* A retry is always the same kind of trip as the one it replaces. */}
        {editOf || retryOf ? (
          <Notice icon="retry" tone="info" testID="retry-note">{editOf ? t('delivery.editNote') : t('delivery.retryNote', { kind: runKindLabel(t, kind) })}</Notice>
        ) : (
          <Segmented
            options={(['delivery', 'pickup'] as RunKind[]).map((k) => ({ key: k, label: runKindLabel(t, k) }))}
            value={kind}
            onChange={setKind}
          />
        )}

        <Card>
          <CardHeader title={t('delivery.window')} />
          <Txt size="sm" color={c.textMuted}>{t('delivery.windowHint')}</Txt>
          {/* Tapped, not typed. The box stays underneath for a date further out than the chips
              reach — a wedding two months away is rare but real, and a picker that cannot express
              it would be worse than the typing it replaced. */}
          <Txt variant="bold" size="sm">{t('delivery.day')}</Txt>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {NEXT_DAYS.map((d) => (
              <ChoiceChip key={d} testID={`day-${d}`} label={dayChipLabel(t, d, lang)} selected={day === d} onPress={() => setDay(d)} />
            ))}
          </ScrollView>
          <Field testID="schedule-day" label={t('delivery.dayOther')} value={day} onChangeText={setDay} placeholder="2026-12-01" maxLength={10} keyboardType="numbers-and-punctuation" />

          {/* A time is one of thirty-six, so here the chips replace typing outright. */}
          <Txt variant="bold" size="sm">{t('delivery.from')}</Txt>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {HALF_HOURS.map((h) => (
              <ChoiceChip key={h} testID={`from-${h}`} label={formatClock(h)} selected={from === h} onPress={() => setFrom(h)} />
            ))}
          </ScrollView>
          <Txt variant="bold" size="sm">{t('delivery.to')}</Txt>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {HALF_HOURS.map((h) => (
              <ChoiceChip key={h} testID={`to-${h}`} label={formatClock(h)} selected={to === h} onPress={() => setTo(h)} />
            ))}
          </ScrollView>
          {submitted && windowError ? (
            <Txt size="sm" color={c.danger} testID="window-error">{t(`delivery.windowError.${windowError}`)}</Txt>
          ) : null}
        </Card>

        <Card>
          <CardHeader title={t('delivery.where')} />
          <Field testID="schedule-address" label={`${t('delivery.address')} ${t('form.optional')}`} hint={t('delivery.addressHint')}
            value={address} onChangeText={setAddress} multiline maxLength={300}
            error={submitted && addressError ? t('delivery.addressShort') : null} />
          <Field testID="schedule-landmark" label={`${t('delivery.landmark')} ${t('form.optional')}`} value={landmark} onChangeText={setLandmark} maxLength={120} />
          <Field testID="schedule-contact-name" label={`${t('delivery.contactName')} ${t('form.optional')}`} value={contactName} onChangeText={setContactName} maxLength={80} />
          <Field testID="schedule-contact-phone" label={`${t('delivery.contactPhone')} ${t('form.optional')}`} value={contactPhone}
            onChangeText={(v) => setContactPhone(v.replace(/\D/g, ''))} keyboardType="phone-pad" maxLength={10} prefix="+91" />
          <Field testID="schedule-instructions" label={`${t('delivery.instructions')} ${t('form.optional')}`} hint={t('delivery.instructionsHint')}
            value={instructions} onChangeText={setInstructions} multiline maxLength={1000} />
        </Card>

        <Card>
          <CardHeader title={t('delivery.driver')} />
          <Txt size="sm" color={c.textMuted}>{t('delivery.driverOptional')}</Txt>
          <View style={styles.chips}>
            {(drivers.data ?? []).map((d) => (
              <ChoiceChip key={d.id} testID={`schedule-driver-${d.id}`} label={d.name} selected={driverId === d.id}
                onPress={() => setDriverId(driverId === d.id ? null : d.id)} />
            ))}
          </View>

          {vehicles.data?.length ? (
            <>
              <Txt variant="bold" size="sm" style={{ marginTop: space.md }}>{t('delivery.vehicle')}</Txt>
              <View style={styles.chips}>
                {vehicles.data.map((v) => (
                  <ChoiceChip key={v.id} testID={`schedule-vehicle-${v.id}`} label={v.name} selected={vehicleId === v.id}
                    onPress={() => setVehicleId(vehicleId === v.id ? null : v.id)} />
                ))}
              </View>
            </>
          ) : null}

          {/* Helpers riding along. More than one, so these are multi-select. */}
          {staff.data?.length ? (
            <>
              <Txt variant="bold" size="sm" style={{ marginTop: space.md }}>{t('delivery.staff')}</Txt>
              <View style={styles.chips}>
                {staff.data.map((s) => (
                  <ChoiceChip key={s.id} multi testID={`schedule-staff-${s.id}`} label={s.name} selected={staffIds.includes(s.id)}
                    onPress={() => setStaffIds((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))} />
                ))}
              </View>
            </>
          ) : null}
        </Card>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
});
