import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type DriverTask } from '@eventseva/app-shared';
import { api } from '../../lib/api';
import { errorText } from '../../lib/errors';
import { customerCode } from '../../lib/handoverCode';
import { canFail, invalidateDeliveries, nextStep, runKindLabel, runStatusLabel, useDriverTask, windowLabel } from '../../lib/delivery';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useEvidencePhotos } from '../../hooks/useEvidencePhotos';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card, CardHeader, Row } from '../../components/Card';
import { Pill } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Notice } from '../../components/Notice';
import { ReasonSheet } from '../../components/ReasonSheet';
import { Screen } from '../../components/Screen';
import { QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';
import { STATUS_TONE } from '../deliveries/index';

/** One stop: where to go, what to carry, and the customer's code at the gate. */
export default function DriverTaskScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useDriverTask(id ?? null);

  return (
    <Screen back scroll title={t('driver.stop')} testID="driver-task" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <QueryView query={query}>{(task) => <Task task={task} />}</QueryView>
    </Screen>
  );
}

function Task({ task }: { task: DriverTask }) {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, { returned: string; damaged: string; missing: string }>>({});
  const [failing, setFailing] = useState(false);
  // The lorry as it was loaded. A damage claim weeks later is argued from these.
  const { photos, uploading, add: addPhotos, full } = useEvidencePhotos();
  /**
   * A second, separate set for the gate.
   *
   * The same hook instance would carry the loading-bay photos into the handover: a driver who
   * dispatched and delivered without leaving the screen would attach the "before" pictures to the
   * gate record, which is the one place they would be read as "after". Two instances, two sets.
   */
  const gate = useEvidencePhotos();
  const step = nextStep(task);
  const lines = task.lines ?? [];

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object; message: string }) =>
      api.post<DriverTask>(`/v1/driver/tasks/${task.id}/${path}`, body ?? {}),
    onSuccess: (_r, v) => {
      invalidateDeliveries(qc, { runId: task.id, bookingId: task.bookingId });
      toast.success(v.message);
      setCode('');
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  const num = (v: string) => (v.trim() ? Number(v.replace(/\D/g, '')) : 0);
  const loadQty = (lineId: string, booked: number) => (qty[lineId] !== undefined ? qty[lineId] : String(booked));
  const countOf = (lineId: string, out: number) => counts[lineId] ?? { returned: String(out), damaged: '', missing: '' };

  /**
   * A pickup's three numbers must add up to what actually went out. The server refuses anything else
   * with `RETURN_COUNT_MISMATCH`; the button is disabled first so a driver standing at a gate is told
   * before they send it, not after.
   */
  const mismatched = lines.filter((l) => l.dispatchedQty > 0).filter((l) => {
    const k = countOf(l.id, l.dispatchedQty);
    return num(k.returned) + num(k.damaged) + num(k.missing) !== l.dispatchedQty;
  });

  return (
    <View style={{ gap: space.lg }}>
      <Card>
        <CardHeader
          title={runKindLabel(t, task.kind)}
          right={<Pill label={runStatusLabel(t, task.status)} tone={STATUS_TONE[task.status]} testID="task-status" />}
        />
        <Txt size="md" testID="task-window">{windowLabel(task.windowFrom, task.windowTo, lang)}</Txt>
        <Txt size="xs" color={c.textMuted}>{task.vendorName}</Txt>

        <Row first>
          <Txt size="sm" color={c.textMuted}>{t('delivery.address')}</Txt>
        </Row>
        <Txt size="md" testID="task-address">{task.address}</Txt>
        {task.landmark ? <Txt size="sm" color={c.textMuted}>{task.landmark}</Txt> : null}

        <View style={styles.actions}>
          {task.lat !== null && task.lng !== null ? (
            <Button kind="secondary" icon="navigate" testID="task-navigate" label={t('driver.navigate')}
              onPress={() => void Linking.openURL(`geo:${task.lat},${task.lng}?q=${task.lat},${task.lng}`)} />
          ) : null}
          {task.contactPhone ? (
            <Button kind="secondary" icon="phone" testID="task-call" label={t('driver.call')}
              onPress={() => void Linking.openURL(`tel:+91${task.contactPhone}`)} />
          ) : null}
        </View>
        {task.contactName ? <Txt size="sm" color={c.textMuted} testID="task-contact">{task.contactName}</Txt> : null}

        {task.instructions ? <Notice icon="alert" tone="info" testID="task-instructions">{task.instructions}</Notice> : null}
      </Card>

      {task.failureReason ? (
        <Notice icon="alert" tone="danger" title={t('delivery.failed')} testID="task-failure">{task.failureReason}</Notice>
      ) : null}

      {/* Loading the lorry. */}
      {step === 'dispatch' ? (
        <Card testID="task-load">
          <CardHeader title={t('driver.load')} />
          <Txt size="sm" color={c.textMuted}>{t('driver.loadHint')}</Txt>
          {lines.map((l, i) => (
            <Row key={l.id} first={i === 0}>
              <Txt size="md" style={{ flex: 1 }}>{l.name}</Txt>
              <View style={{ width: 96 }}>
                <Field testID={`load-qty-${l.id}`} value={loadQty(l.id, l.qty)} keyboardType="number-pad" maxLength={6}
                  onChangeText={(v) => setQty((p) => ({ ...p, [l.id]: v.replace(/\D/g, '') }))}
                  error={num(loadQty(l.id, l.qty)) > l.qty ? t('delivery.tooMany', { n: l.qty }) : null} />
              </View>
            </Row>
          ))}
          <Button kind="outline" icon="image" testID="task-photos" loading={uploading} disabled={full}
            label={photos.length ? t('delivery.photosAdded', { count: photos.length }) : t('delivery.addPhotos')}
            onPress={() => void addPhotos()} />
          <Button testID="task-dispatch" icon="car" label={t('driver.dispatch')} loading={act.isPending}
            disabled={!lines.length || lines.some((l) => num(loadQty(l.id, l.qty)) > l.qty)}
            onPress={() => act.mutate({
              path: 'dispatch',
              body: {
                lines: lines.map((l) => ({ lineId: l.id, qty: num(loadQty(l.id, l.qty)) })),
                ...(photos.length ? { photos } : {}),
              },
              message: t('driver.done.dispatch'),
            })} />
        </Card>
      ) : null}

      {step === 'start' ? (
        <Button testID="task-start" icon="navigate" label={t('driver.setOff')} loading={act.isPending}
          onPress={() => act.mutate({ path: 'start', message: t('driver.done.start') })} />
      ) : null}

      {/* The gate. */}
      {step === 'confirm' ? (
        <Card testID="task-gate">
          <CardHeader title={t(task.kind === 'pickup' ? 'driver.countBack' : 'driver.handOver')} />

          {task.kind === 'pickup' ? (
            <>
              <Txt size="sm" color={c.textMuted}>{t('driver.countHint')}</Txt>
              {lines.filter((l) => l.dispatchedQty > 0).map((l, i) => {
                const k = countOf(l.id, l.dispatchedQty);
                // Read the previous state rather than the `k` this render closed over: typing into
                // all three boxes in a row would otherwise have each one write back the other two
                // as they were before the first keystroke, quietly undoing them.
                const set = (field: 'returned' | 'damaged' | 'missing') => (v: string) =>
                  setCounts((p) => {
                    const cur = p[l.id] ?? { returned: String(l.dispatchedQty), damaged: '', missing: '' };
                    return { ...p, [l.id]: { ...cur, [field]: v.replace(/\D/g, '') } };
                  });
                return (
                  <Row key={l.id} first={i === 0} style={{ flexDirection: 'column', alignItems: 'stretch', gap: space.sm }}>
                    <Txt variant="bold" size="md">{l.name} · {l.dispatchedQty}</Txt>
                    <View style={{ flexDirection: 'row', gap: space.sm }}>
                      <View style={{ flex: 1 }}><Field testID={`back-returned-${l.id}`} label={t('driver.returned')} value={k.returned} onChangeText={set('returned')} keyboardType="number-pad" maxLength={6} /></View>
                      <View style={{ flex: 1 }}><Field testID={`back-damaged-${l.id}`} label={t('driver.damaged')} value={k.damaged} onChangeText={set('damaged')} keyboardType="number-pad" maxLength={6} /></View>
                      <View style={{ flex: 1 }}><Field testID={`back-missing-${l.id}`} label={t('driver.missing')} value={k.missing} onChangeText={set('missing')} keyboardType="number-pad" maxLength={6} /></View>
                    </View>
                  </Row>
                );
              })}
              {mismatched.length ? (
                <Notice icon="alert" tone="warning" testID="count-mismatch">{t('driver.countMismatch', { n: mismatched.length })}</Notice>
              ) : null}
            </>
          ) : (
            <Txt size="sm" color={c.textMuted}>{t('driver.handOverHint')}</Txt>
          )}

          {/* What the driver saw at the gate. The API has taken photos on this route all along;
              only this screen never offered them, so a disputed handover had the vendor's
              loading-bay pictures and nothing from the doorstep. */}
          <Button kind="outline" icon="image" testID="gate-photos" loading={gate.uploading} disabled={gate.full}
            label={gate.photos.length ? t('delivery.photosAdded', { count: gate.photos.length }) : t('delivery.addPhotos')}
            onPress={() => void gate.add()} />

          <Field
            testID="task-code"
            label={`${t('handoverCode.label')} ${t('form.optional')}`}
            hint={t('handoverCode.hint')}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, ''))}
            keyboardType="number-pad"
            maxLength={6}
          />

          <Button
            testID="task-confirm"
            icon="check"
            label={t('driver.confirm')}
            loading={act.isPending}
            disabled={task.kind === 'pickup' && mismatched.length > 0}
            onPress={() =>
              act.mutate({
                path: 'confirm',
                body: task.kind === 'pickup'
                  ? {
                      returnLines: lines.filter((l) => l.dispatchedQty > 0).map((l) => {
                        const k = countOf(l.id, l.dispatchedQty);
                        return { lineId: l.id, returned: num(k.returned), damaged: num(k.damaged), missing: num(k.missing) };
                      }),
                      ...customerCode(code),
                      ...(gate.photos.length ? { photos: gate.photos } : {}),
                    }
                  : {
                      lines: lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty || l.qty })),
                      ...customerCode(code),
                      ...(gate.photos.length ? { photos: gate.photos } : {}),
                    },
                message: t('driver.done.confirm'),
              })
            }
          />
        </Card>
      ) : null}

      {task.completedAt ? (
        <Row>
          <Txt size="sm" color={c.textMuted}>{t('delivery.step.completed')}</Txt>
          <Txt size="sm">{formatDateTime(task.completedAt, lang)}</Txt>
        </Row>
      ) : null}

      {canFail(task.status) ? (
        <Button testID="task-fail" kind="dangerOutline" label={t('driver.cannotDeliver')} disabled={act.isPending} onPress={() => setFailing(true)} />
      ) : null}

      <ReasonSheet
        visible={failing}
        title={t('delivery.failTitle')}
        message={t('delivery.failBody')}
        quickReasons={[t('delivery.reasons.noone'), t('delivery.reasons.locked'), t('delivery.reasons.breakdown'), t('delivery.reasons.refused')]}
        confirmLabel={t('delivery.markFailed')}
        loading={act.isPending}
        onClose={() => setFailing(false)}
        onConfirm={(reason) => {
          setFailing(false);
          act.mutate({ path: 'fail', body: { reason }, message: t('driver.done.fail') });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
});
