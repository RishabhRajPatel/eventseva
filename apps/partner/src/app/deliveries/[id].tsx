import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type DeliveryRun, type VendorDriver } from '@eventseva/app-shared';
import { api } from '../../lib/api';
import { confirm } from '../../lib/confirm';
import { errorText } from '../../lib/errors';
import { customerCode } from '../../lib/handoverCode';
import {
  canCancel, canEdit, canFail, invalidateDeliveries, nextStep, runKindLabel, runStatusLabel, useDelivery, useDrivers, windowLabel,
} from '../../lib/delivery';
import { useRental } from '../../lib/inventory';
import type { SignedPhoto } from '../../lib/upload';
import { useEvidencePhotos } from '../../hooks/useEvidencePhotos';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card, CardHeader, Row } from '../../components/Card';
import { ChoiceChip, Pill } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Notice } from '../../components/Notice';
import { ReasonSheet } from '../../components/ReasonSheet';
import { Screen } from '../../components/Screen';
import { QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';
import { STATUS_TONE } from './index';

/** One trip: where it is going, who is driving, and the one button that moves it forward. */
export default function DeliveryScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useDelivery(id ?? null);

  return (
    <Screen back scroll title={t('delivery.one')} testID="delivery" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <QueryView query={query}>{(run) => <Detail run={run} />}</QueryView>
    </Screen>
  );
}

function Detail({ run }: { run: DeliveryRun }) {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const drivers = useDrivers();
  const [code, setCode] = useState('');
  const [failing, setFailing] = useState(false);
  const step = nextStep(run);

  const done = (message: string) => {
    invalidateDeliveries(qc, { runId: run.id, bookingId: run.bookingId });
    toast.success(message);
    setCode('');
  };

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object; message: string }) =>
      api.post<DeliveryRun>(`/v1/partner/deliveries/${run.id}/${path}`, body ?? {}),
    onSuccess: (_r, v) => done(v.message),
    onError: (e) => toast.error(errorText(t, e)),
  });

  const cancel = useMutation({
    mutationFn: () => api.delete(`/v1/partner/deliveries/${run.id}`),
    onSuccess: () => {
      invalidateDeliveries(qc, { runId: run.id, bookingId: run.bookingId });
      toast.success(t('delivery.done.cancel'));
      router.back();
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  const assign = useMutation({
    mutationFn: (driverId: string) => api.post<DeliveryRun>(`/v1/partner/deliveries/${run.id}/driver`, { driverId }),
    onSuccess: () => done(t('delivery.done.assign')),
    onError: (e) => toast.error(errorText(t, e)),
  });

  const busy = act.isPending || assign.isPending || cancel.isPending;

  return (
    <View style={{ gap: space.lg }}>
      <Card>
        <CardHeader
          title={runKindLabel(t, run.kind)}
          right={<Pill label={runStatusLabel(t, run.status)} tone={STATUS_TONE[run.status]} testID="delivery-status" />}
        />
        <Txt size="md" testID="delivery-window">{windowLabel(run.windowFrom, run.windowTo, lang)}</Txt>
        {run.attempt > 1 ? <Txt size="xs" color={c.textMuted}>{t('delivery.attemptN', { n: run.attempt })}</Txt> : null}

        <Row first>
          <Txt size="sm" color={c.textMuted}>{t('delivery.address')}</Txt>
        </Row>
        <Txt size="md" testID="delivery-address">{run.address}</Txt>
        {run.landmark ? <Txt size="sm" color={c.textMuted}>{run.landmark}</Txt> : null}
        {run.instructions ? (
          <Notice icon="alert" tone="info" testID="delivery-instructions">{run.instructions}</Notice>
        ) : null}

        {run.contactName || run.contactPhone ? (
          <Row>
            <Txt size="sm" color={c.textMuted}>{t('delivery.contact')}</Txt>
            <Txt size="sm" testID="delivery-contact">{[run.contactName, run.contactPhone].filter(Boolean).join(' · ')}</Txt>
          </Row>
        ) : null}
      </Card>

      {/* Who is driving. A trip that has left cannot change hands, so the picker goes away then. */}
      <Card>
        <CardHeader title={t('delivery.driver')} />
        {run.driver ? (
          <Row first>
            <Txt size="md" testID="delivery-driver">{run.driver.name}</Txt>
            {run.driver.hasLogin ? <Pill label={t('delivery.hasLogin')} tone="success" /> : <Pill label={t('delivery.noLogin')} tone="neutral" />}
          </Row>
        ) : (
          <Txt size="sm" color={c.onWarning} testID="delivery-no-driver">{t('delivery.noDriver')}</Txt>
        )}

        {run.status === 'scheduled' || run.status === 'assigned' ? (
          <View style={styles.chips}>
            {(drivers.data ?? []).map((d: VendorDriver) => (
              <ChoiceChip
                key={d.id}
                testID={`pick-driver-${d.id}`}
                label={d.openTasks ? t('delivery.driverBusy', { name: d.name, n: d.openTasks }) : d.name}
                selected={run.driver?.id === d.id}
                disabled={busy}
                onPress={() => assign.mutate(d.id)}
              />
            ))}
            {drivers.isSuccess && !drivers.data.length ? (
              <Button kind="secondary" testID="add-driver" label={t('delivery.addDriver')} onPress={() => router.push('/drivers')} />
            ) : null}
          </View>
        ) : null}

        {run.vehicle ? <Row><Txt size="sm" color={c.textMuted}>{t('delivery.vehicle')}</Txt><Txt size="sm">{run.vehicle.name}</Txt></Row> : null}
        {run.staff.length ? (
          <Row><Txt size="sm" color={c.textMuted}>{t('delivery.staff')}</Txt><Txt size="sm">{run.staff.map((s) => s.name).join(', ')}</Txt></Row>
        ) : null}
      </Card>

      {run.failureReason ? (
        <Notice icon="alert" tone="danger" title={t('delivery.failed')} testID="delivery-failure">{run.failureReason}</Notice>
      ) : null}

      <Timeline run={run} />

      {/* The one step that moves this trip forward. */}
      {step === 'dispatch' ? (
        <DispatchCard run={run} busy={busy} onSend={(lines, extra) => act.mutate({ path: 'dispatch', body: { lines, ...extra }, message: t('delivery.done.dispatch') })} />
      ) : null}

      {step === 'start' ? (
        <Button testID="delivery-start" icon="navigate" label={t('delivery.start')} loading={busy}
          onPress={() => act.mutate({ path: 'start', message: t('delivery.done.start') })} />
      ) : null}

      {step === 'confirm' ? (
        <Card>
          <CardHeader title={t(run.kind === 'pickup' ? 'delivery.confirmPickup' : 'delivery.confirmDelivery')} />
          <Txt size="sm" color={c.textMuted}>{t('delivery.confirmHint')}</Txt>
          <Field
            testID="delivery-code"
            label={`${t('handoverCode.label')} ${t('form.optional')}`}
            hint={t('handoverCode.hint')}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, ''))}
            keyboardType="number-pad"
            maxLength={6}
          />
          <Button testID="delivery-confirm" icon="check" label={t('delivery.confirm')} loading={busy}
            onPress={() => act.mutate({ path: 'confirm', body: { ...customerCode(code) }, message: t('delivery.done.confirm') })} />
        </Card>
      ) : null}

      {step === 'retry' ? (
        <Button testID="delivery-retry" icon="retry" kind="secondary" label={t('delivery.retry')}
          onPress={() => router.push(`/deliveries/new?bookingId=${run.bookingId}&kind=${run.kind}&retryOf=${run.id}`)} />
      ) : null}

      <View style={{ gap: space.sm }}>
        {canEdit(run.status) ? (
          <Button testID="delivery-edit" kind="secondary" icon="edit" label={t('delivery.edit')} disabled={busy}
            onPress={() => router.push(`/deliveries/new?bookingId=${run.bookingId}&editOf=${run.id}`)} />
        ) : null}
        {canFail(run.status) ? (
          <Button testID="delivery-fail" kind="dangerOutline" label={t('delivery.markFailed')} disabled={busy} onPress={() => setFailing(true)} />
        ) : null}
        {canCancel(run.status) ? (
          <Button
            testID="delivery-cancel"
            kind="dangerOutline"
            label={t('delivery.cancel')}
            loading={cancel.isPending}
            onPress={() => {
              void confirm({
                title: t('delivery.cancelTitle'),
                body: t('delivery.cancelBody'),
                confirmLabel: t('delivery.cancel'),
                cancelLabel: t('common.keep'),
                destructive: true,
              }).then((ok) => ok && cancel.mutate());
            }}
          />
        ) : null}
      </View>

      <ReasonSheet
        visible={failing}
        title={t('delivery.failTitle')}
        message={t('delivery.failBody')}
        quickReasons={[t('delivery.reasons.noone'), t('delivery.reasons.locked'), t('delivery.reasons.breakdown'), t('delivery.reasons.refused')]}
        confirmLabel={t('delivery.markFailed')}
        loading={busy}
        onClose={() => setFailing(false)}
        onConfirm={(reason) => {
          setFailing(false);
          act.mutate({ path: 'fail', body: { reason }, message: t('delivery.done.fail') });
        }}
      />
    </View>
  );
}

/**
 * Counting the lorry out of the yard.
 *
 * The quantities default to what the booking says, and the vendor may send less — a line short on
 * the day is a real thing. What they may **not** do is send more than was booked: the server refuses
 * it, and the box refuses it first so the vendor is told at the keyboard.
 */
function DispatchCard({ run, busy, onSend }: { run: DeliveryRun; busy: boolean; onSend: (lines: { lineId: string; qty: number }[], extra: { note?: string; photos?: SignedPhoto[] }) => void }) {
  const { t } = useTranslation();
  const rental = useRental(run.bookingId);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  // What left the yard, photographed as it left: the record a damage claim is argued from later.
  const { photos, uploading, add: addPhotos, full } = useEvidencePhotos();

  const lines = rental.data?.lines ?? [];
  const value = (lineId: string, booked: number) => (qty[lineId] !== undefined ? qty[lineId] : String(booked));
  const num = (v: string) => (v.trim() ? Number(v.replace(/\D/g, '')) : 0);
  const tooMany = lines.filter((l) => num(value(l.id, l.qty)) > l.qty);

  return (
    <Card testID="dispatch-card">
      <CardHeader title={t('delivery.dispatch')} />
      <Txt size="sm" color={c.textMuted}>{t('delivery.dispatchHint')}</Txt>

      {lines.map((l, i) => (
        <Row key={l.id} first={i === 0}>
          <Txt size="md" style={{ flex: 1 }}>{l.item.name}</Txt>
          <View style={{ width: 96 }}>
            <Field
              testID={`dispatch-qty-${l.id}`}
              value={value(l.id, l.qty)}
              onChangeText={(v) => setQty((p) => ({ ...p, [l.id]: v.replace(/\D/g, '') }))}
              keyboardType="number-pad"
              maxLength={6}
              error={num(value(l.id, l.qty)) > l.qty ? t('delivery.tooMany', { n: l.qty }) : null}
            />
          </View>
        </Row>
      ))}

      <Field testID="dispatch-note" label={`${t('delivery.note')} ${t('form.optional')}`} value={note} onChangeText={setNote} maxLength={500} />
      <Button kind="outline" icon="image" testID="dispatch-photos" loading={uploading} disabled={full}
        label={photos.length ? t('delivery.photosAdded', { count: photos.length }) : t('delivery.addPhotos')}
        onPress={() => void addPhotos()} />

      <Button
        testID="dispatch-send"
        icon="car"
        label={t('delivery.dispatch')}
        loading={busy || rental.isPending}
        disabled={!lines.length || tooMany.length > 0}
        onPress={() =>
          onSend(lines.map((l) => ({ lineId: l.id, qty: num(value(l.id, l.qty)) })), {
            note: note.trim() || undefined,
            photos: photos.length ? photos : undefined,
          })
        }
      />
    </Card>
  );
}

/** What has already happened, with the time it happened — the record, not a guess from the status. */
function Timeline({ run }: { run: DeliveryRun }) {
  const { t } = useTranslation();
  const lang = useLang();
  const steps: [string, string | null][] = [
    ['created', run.createdAt],
    ['assigned', run.assignedAt],
    ['dispatched', run.dispatchedAt],
    ['started', run.startedAt],
    ['completed', run.completedAt],
  ];
  const happened = steps.filter(([, at]) => at);
  if (!happened.length) return null;

  return (
    <Card testID="delivery-timeline">
      <CardHeader title={t('delivery.timeline')} />
      {happened.map(([key, at], i) => (
        <Row key={key} first={i === 0}>
          <Txt size="sm">{t(`delivery.step.${key}`)}</Txt>
          <Txt size="sm" color={c.textMuted}>{formatDateTime(at!, lang)}</Txt>
        </Row>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
});
