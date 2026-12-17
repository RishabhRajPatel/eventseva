import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, rupees, type DamageReport, type ResponsibleParty } from '@eventseva/app-shared';
import { api } from '../../lib/api';
import { confirm } from '../../lib/confirm';
import { errorText } from '../../lib/errors';
import {
  canCharge, canRepair, canResolve, categoryLabel, invalidateDamage, nextRepair, partyLabel, repairLabel,
  reportKindLabel, reportStatusLabel, RESPONSIBLE_PARTIES, useDamageReport,
} from '../../lib/damage';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useEvidencePhotos } from '../../hooks/useEvidencePhotos';
import { useLang } from '../../hooks/useLang';
import { Button } from '../../components/Button';
import { Card, CardHeader, Row } from '../../components/Card';
import { ChoiceChip, Pill } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';
import { REPORT_TONE } from './index';

/** One damage or missing-item report: what happened, what it costs, and the argument about it. */
export default function DamageReportScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useDamageReport(id ?? null);

  return (
    <Screen back scroll title={t('damage.one')} testID="damage-report" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <QueryView query={query}>{(r) => <Detail report={r} />}</QueryView>
    </Screen>
  );
}

function Detail({ report: r }: { report: DamageReport }) {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const [expense, setExpense] = useState('');
  const [party, setParty] = useState<ResponsibleParty | null>(null);
  const [resolution, setResolution] = useState('');
  const { photos, uploading, add: addPhotos, clear: clearPhotos, full } = useEvidencePhotos();

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object; message: string }) =>
      api.post<DamageReport>(`/v1/partner/damage-reports/${r.id}/${path}`, body ?? {}),
    onSuccess: (_d, v) => {
      invalidateDamage(qc, { reportId: r.id, bookingId: r.bookingId });
      toast.success(v.message);
      setComment('');
      setExpense('');
      clearPhotos();
    },
    onError: (e) => toast.error(errorText(t, e)),
  });
  const busy = act.isPending;
  const step = nextRepair(r.repairStatus);

  return (
    <View style={{ gap: space.lg }}>
      {/* ---------- what happened ---------- */}
      <Card>
        <CardHeader
          title={r.itemName}
          right={<Pill label={reportStatusLabel(t, r.status)} tone={REPORT_TONE[r.status]} testID="report-status" />}
        />
        <Txt size="md" testID="report-what">
          {t('damage.qtyOf', { n: r.qty, kind: reportKindLabel(t, r.kind) })} · {categoryLabel(t, r.category)}
        </Txt>
        <Txt size="sm" testID="report-description">{r.description}</Txt>

        {/* The "before" is the whole reason the dispatch condition is recorded. */}
        {r.conditionBefore || r.dispatchNote ? (
          <Notice icon="alert" tone="info" title={t('damage.beforeTitle')} testID="report-before">
            {[r.conditionBefore ? t(`inventory.condition.${r.conditionBefore}`) : null, r.dispatchNote].filter(Boolean).join(' — ')}
          </Notice>
        ) : null}

        {r.kind === 'missing' ? (
          <Row first>
            <Txt size="sm" color={c.textMuted}>{t('damage.outVsBack')}</Txt>
            <Txt size="sm" testID="report-counts">{t('damage.outVsBackValue', { out: r.expectedQty, back: r.returnedQty })}</Txt>
          </Row>
        ) : null}

        <Row>
          <Txt size="sm" color={c.textMuted}>{t('damage.estimatedCost')}</Txt>
          <Txt size="sm">{rupees(r.estimatedCostPaise)}</Txt>
        </Row>
        {r.actualCostPaise !== null ? (
          <Row>
            <Txt size="sm" color={c.textMuted}>{t('damage.actualCost')}</Txt>
            <Txt size="sm" testID="report-actual">{rupees(r.actualCostPaise)}</Txt>
          </Row>
        ) : null}
        <Row>
          <Txt size="sm" color={c.textMuted}>{t('damage.responsible')}</Txt>
          <Txt size="sm" testID="report-party">{partyLabel(t, r.responsibleParty)}</Txt>
        </Row>
        {r.resolution ? <Txt size="sm" color={c.textMuted} testID="report-resolution">{r.resolution}</Txt> : null}
      </Card>

      {/* ---------- the money ---------- */}
      <Card>
        <CardHeader title={t('damage.charge')} />
        {r.chargeId ? (
          <Notice icon="rupee" tone="info" testID="report-charged">{t('damage.chargeRaised')}</Notice>
        ) : (
          <Txt size="sm" color={c.textMuted}>{t('damage.chargeHint')}</Txt>
        )}
        {canCharge(r) ? (
          <Button
            testID="report-charge"
            kind="secondary"
            icon="rupee"
            label={t('damage.raiseCharge')}
            loading={busy}
            onPress={() => {
              void confirm({
                title: t('damage.raiseChargeTitle'),
                body: t('damage.raiseChargeBody'),
                confirmLabel: t('damage.raiseCharge'),
                cancelLabel: t('common.keep'),
              }).then((ok) => ok && act.mutate({ path: 'charge', message: t('damage.done.charge') }));
            }}
          />
        ) : null}
      </Card>

      {/* ---------- the repair ---------- */}
      {r.kind === 'damage' ? (
        <Card testID="report-repair">
          <CardHeader title={t('damage.repairTitle')} right={<Pill label={repairLabel(t, r.repairStatus)} tone="info" />} />
          {r.repairedAt ? (
            <Row first><Txt size="sm" color={c.textMuted}>{t('damage.repairedOn')}</Txt><Txt size="sm">{formatDateTime(r.repairedAt, lang)}</Txt></Row>
          ) : null}

          {canRepair(r) ? (
            <>
              {/* The expense is recorded with the step that finishes it, not guessed earlier. */}
              {step === 'repaired' ? (
                <Field testID="repair-expense" label={`${t('damage.repairExpense')} ${t('form.optional')}`} value={expense}
                  onChangeText={(v) => setExpense(v.replace(/\D/g, ''))} keyboardType="number-pad" prefix="₹" maxLength={8} />
              ) : null}
              {step ? (
                <Button testID="repair-next" label={t(`damage.repairAction.${step}`)} loading={busy}
                  onPress={() => act.mutate({
                    path: 'repair',
                    body: { status: step, ...(expense.trim() ? { expensePaise: Number(expense) * 100 } : {}) },
                    message: t(`damage.done.repair.${step}`),
                  })} />
              ) : null}
              <Button
                testID="repair-write-off"
                kind="dangerOutline"
                label={t('damage.writeOff')}
                loading={busy}
                onPress={() => {
                  void confirm({
                    title: t('damage.writeOffTitle', { n: r.qty, item: r.itemName }),
                    body: t('damage.writeOffBody'),
                    confirmLabel: t('damage.writeOff'),
                    cancelLabel: t('common.keep'),
                    destructive: true,
                  }).then((ok) => ok && act.mutate({ path: 'repair', body: { status: 'written_off' }, message: t('damage.done.repair.written_off') }));
                }}
              />
            </>
          ) : null}
        </Card>
      ) : null}

      {/* ---------- evidence ---------- */}
      <Card testID="report-evidence">
        <CardHeader title={t('damage.evidence', { count: r.evidence?.length ?? 0 })} />
        <Txt size="sm" color={c.textMuted}>{t('damage.evidenceHint')}</Txt>
        {(r.evidence ?? []).map((e) => (
          <Row key={e.id} first={e.id === r.evidence?.[0]?.id}>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size="sm">{e.note ?? t('damage.aPhoto')}</Txt>
              <Txt size="xs" color={c.textMuted}>
                {t(`damage.by.${e.uploadedRole}`)} · {formatDateTime(e.createdAt, lang)}
              </Txt>
            </View>
            <Pill label={t(`damage.role.${e.role}`)} tone="neutral" />
          </Row>
        ))}

        {canResolve(r) || r.status === 'escalated' ? (
          <View style={{ gap: space.sm, marginTop: space.sm }}>
            <Field testID="evidence-note" label={`${t('damage.addNote')} ${t('form.optional')}`} value={comment}
              onChangeText={setComment} multiline maxLength={2000} />
            <Button kind="outline" icon="image" testID="evidence-photos" loading={uploading} disabled={full}
              label={photos.length ? t('delivery.photosAdded', { count: photos.length }) : t('delivery.addPhotos')}
              onPress={() => void addPhotos()} />
            <Button
              testID="evidence-add"
              kind="secondary"
              label={t('damage.addEvidence')}
              loading={busy}
              disabled={!photos.length && comment.trim().length < 1}
              onPress={() => act.mutate({
                path: 'evidence',
                body: { ...(photos.length ? { photos } : {}), ...(comment.trim() ? { note: comment.trim() } : {}) },
                message: t('damage.done.evidence'),
              })}
            />
          </View>
        ) : null}
      </Card>

      {/* ---------- the history ---------- */}
      <Card testID="report-history">
        <CardHeader title={t('damage.history')} />
        {(r.history ?? []).map((h, i) => (
          <Row key={h.id} first={i === 0}>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size="sm">{t(`damage.event.${h.event}`)}</Txt>
              {h.note ? <Txt size="xs" color={c.textMuted}>{h.note}</Txt> : null}
            </View>
            <Txt size="xs" color={c.textMuted}>{t(`damage.by.${h.actorRole}`)}</Txt>
          </Row>
        ))}
      </Card>

      {/* ---------- closing it ---------- */}
      {canResolve(r) ? (
        <Card testID="report-resolve">
          <CardHeader title={t('damage.resolveTitle')} />
          {/* Nothing here is preselected. Saying who is answerable is a decision, not a default. */}
          <Txt size="sm" color={c.textMuted}>{t('damage.resolveHint')}</Txt>
          <View style={styles.chips}>
            {RESPONSIBLE_PARTIES.map((p) => (
              <ChoiceChip key={p} testID={`party-${p}`} label={partyLabel(t, p)} selected={party === p} onPress={() => setParty(p)} />
            ))}
          </View>
          <Field testID="resolve-note" label={t('damage.resolution')} value={resolution} onChangeText={setResolution} multiline maxLength={2000} />
          <Button
            testID="report-resolve-save"
            label={t('damage.resolve')}
            loading={busy}
            disabled={!party || resolution.trim().length < 3}
            onPress={() => act.mutate({
              path: 'resolve',
              body: { responsibleParty: party, resolution: resolution.trim() },
              message: t('damage.done.resolve'),
            })}
          />
          <Button testID="report-escalate" kind="outline" label={t('damage.escalate')} loading={busy}
            onPress={() => act.mutate({ path: 'escalate', body: { note: comment.trim() || undefined }, message: t('damage.done.escalate') })} />
          <Button testID="report-withdraw" kind="dangerOutline" label={t('damage.withdraw')} loading={busy}
            onPress={() => {
              void confirm({
                title: t('damage.withdrawTitle'),
                body: t('damage.withdrawBody'),
                confirmLabel: t('damage.withdraw'),
                cancelLabel: t('common.keep'),
                destructive: true,
              }).then((ok) => ok && act.mutate({ path: 'withdraw', body: { note: comment.trim() || undefined }, message: t('damage.done.withdraw') }));
            }} />
        </Card>
      ) : r.status === 'escalated' ? (
        <Notice icon="clock" tone="warning" testID="report-with-team">{t('damage.withTeam')}</Notice>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
});
