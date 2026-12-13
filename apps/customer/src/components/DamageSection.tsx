// Phase E, customer side — what the vendor says came back broken or short, and the customer's reply.
//
// The point of this section is that a damage claim is an **argument with two sides**, not a bill.
// Nothing here has taken any money: a charge, if one was raised, is answered through the charges
// section that already exists. What this adds is the customer's ability to see the claim, put their
// own account and their own photos on the record, and say they do not accept it.
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type Booking, type DamageReport } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { errorText } from '../lib/errors';
import { LicencePhotoError, pickAndUploadAnswerPhoto } from '../lib/licencePhoto';
import { type StatusTone } from '../lib/booking';
import { c, space } from '../lib/theme';
import { useLanguage } from '../hooks/useLanguage';
import { AppText } from './AppText';
import { Card, Divider, Notice, Pill } from './Bits';
import { Button } from './Button';
import { TextField } from './Form';
import { useToast } from './Toast';

export const damageKey = (bookingId: string) => ['damage', bookingId] as const;

/** `MAX_PHOTOS` in DamageService — one piece of evidence carries at most ten. */
const MAX_PHOTOS = 10;

/** Cloudinary's signed reply, in the shape the API's `SignedPhotoDto` expects. */
interface SignedPhoto {
  publicId: string;
  version: number;
  signature: string;
}

const TONE: Record<DamageReport['status'], StatusTone> = {
  open: 'peach',
  under_review: 'lavender',
  agreed: 'mint',
  disputed: 'ink',
  escalated: 'ink',
  resolved: 'mint',
  withdrawn: 'muted',
};

/** Reports raised against this booking. Nothing shows until a vendor raises one. */
export function DamageSection({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: damageKey(booking.id),
    queryFn: () => api.damageReports(booking.id),
  });

  const reports = query.data?.items ?? [];
  if (!reports.length) return null;

  return (
    <View testID="damage-section">
      <Card style={styles.card}>
        <AppText variant="bold" size="md">{t('damage.title')}</AppText>
        <AppText size="sm" style={styles.muted}>{t('damage.intro')}</AppText>
        {reports.map((r, i) => (
          <View key={r.id}>
            {i > 0 ? <Divider /> : null}
            <ReportRow booking={booking} report={r} />
          </View>
        ))}
      </Card>
    </View>
  );
}

function ReportRow({ booking, report: r }: { booking: Booking; report: DamageReport }) {
  const { t } = useTranslation();
  const { lang } = useLanguage();
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  /**
   * The customer's own photos, uploaded before the report is told about them.
   *
   * They go to the customer's own private folder, and the signature Cloudinary returns is what the
   * API checks — so a customer can only ever attach a file they uploaded themselves. Until now they
   * could write a statement and not show anything, which in an argument about a broken chair is the
   * half that matters least.
   */
  const [photos, setPhotos] = useState<SignedPhoto[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object; message: string }) =>
      api.answerDamageReport(booking.id, r.id, path, body),
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: damageKey(booking.id) });
      toast.success(v.message);
      setNote('');
      setPhotos([]);
      setPhotoProblem(null);
      setOpen(false);
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  async function attach() {
    if (attaching) return;
    setPhotoProblem(null);
    setAttaching(true);
    try {
      const photo = await pickAndUploadAnswerPhoto();
      // The API takes at most ten on one piece of evidence; stop at the same number rather than
      // uploading a file the server is going to refuse.
      if (photo) setPhotos((p) => (p.length >= MAX_PHOTOS ? p : [...p, { publicId: photo.publicId, version: photo.version, signature: photo.signature }]));
    } catch (e) {
      setPhotoProblem(e instanceof LicencePhotoError && e.code === 'FILE_TOO_BIG' ? t('damage.photoTooBig') : t('damage.photoFailed'));
    } finally {
      setAttaching(false);
    }
  }

  /** A statement, a photo, or both — the API refuses evidence that is neither. */
  const hasEvidence = note.trim().length > 0 || photos.length > 0;
  const evidenceBody = () => ({ ...(note.trim() ? { note: note.trim() } : {}), ...(photos.length ? { photos } : {}) });

  /** Only a live report takes an answer; a closed one is history. */
  const answerable = !['resolved', 'withdrawn'].includes(r.status);

  return (
    <View style={styles.row} testID={`damage-${r.id}`}>
      <View style={styles.head}>
        <AppText size="md" variant="bold" style={styles.flex}>{r.itemName}</AppText>
        <View testID={`damage-status-${r.id}`}>
          <Pill label={t(`damage.status.${r.status}`)} tone={TONE[r.status]} />
        </View>
      </View>

      <AppText size="sm" testID={`damage-what-${r.id}`}>
        {t('damage.qtyOf', { n: r.qty, kind: t(`damage.kind.${r.kind}`) })} · {t(`damage.category.${r.category}`)}
      </AppText>
      <AppText size="sm" style={styles.muted}>{r.description}</AppText>

      {/* What the vendor wrote down at dispatch: the customer is entitled to see the "before". */}
      {r.dispatchNote || r.conditionBefore ? (
        <AppText size="sm" style={styles.muted} testID={`damage-before-${r.id}`}>
          {t('damage.wentOutAs', {
            condition: [r.conditionBefore ? t(`damage.condition.${r.conditionBefore}`) : null, r.dispatchNote].filter(Boolean).join(' — '),
          })}
        </AppText>
      ) : null}

      {r.kind === 'missing' ? (
        <AppText size="sm" style={styles.muted}>{t('damage.outVsBack', { out: r.expectedQty, back: r.returnedQty })}</AppText>
      ) : null}

      {/* Money, when any was asked for — and said plainly to be a request, not a deduction. */}
      {r.chargeId ? (
        <View testID={`damage-charge-${r.id}`}>
          <Notice tone="peach"><AppText size="sm">{t('damage.chargeRaised')}</AppText></Notice>
        </View>
      ) : (
        <AppText size="sm" style={styles.muted} testID={`damage-nocharge-${r.id}`}>{t('damage.noCharge')}</AppText>
      )}

      {r.resolution ? (
        <View testID={`damage-resolved-${r.id}`}>
          <Notice tone="mint">
            <AppText size="sm">{t('damage.closedAs', { party: t(`damage.party.${r.responsibleParty}`), why: r.resolution })}</AppText>
          </Notice>
        </View>
      ) : null}

      {(r.evidence ?? []).length ? (
        <AppText size="sm" style={styles.muted}>{t('damage.evidenceCount', { count: r.evidence!.length })}</AppText>
      ) : null}
      <AppText size="sm" style={styles.muted}>{formatDateTime(r.createdAt, lang)}</AppText>

      {answerable ? (
        open ? (
          <View style={styles.answer}>
            <TextField
              testID={`damage-note-${r.id}`}
              label={t('damage.yourSide')}
              value={note}
              onChangeText={setNote}
              multiline
              maxLength={2000}
            />
            <Button
              testID={`damage-accept-${r.id}`}
              variant="secondary"
              label={t('damage.accept')}
              onPress={() => act.mutate({ path: 'respond', body: { decision: 'accept', note: note.trim() || undefined }, message: t('damage.done.accept') })}
            />
            <Button
              testID={`damage-dispute-${r.id}`}
              variant="dangerOutline"
              label={t('damage.dispute')}
              onPress={() => act.mutate({ path: 'respond', body: { decision: 'dispute', note: note.trim() || undefined }, message: t('damage.done.dispute') })}
            />
            {photos.length ? (
              <AppText size="sm" style={styles.muted} testID={`damage-photos-${r.id}`}>
                {t('damage.photosAttached', { count: photos.length })}
              </AppText>
            ) : null}
            {photoProblem ? (
              <View testID={`damage-photo-problem-${r.id}`}>
                <Notice tone="peach"><AppText size="sm">{photoProblem}</AppText></Notice>
              </View>
            ) : null}
            <Button
              testID={`damage-photo-${r.id}`}
              variant="outline"
              icon="camera"
              label={photos.length ? t('damage.photoAddAnother') : t('damage.photoAttach')}
              disabled={attaching || photos.length >= MAX_PHOTOS}
              onPress={attach}
            />
            <Button
              testID={`damage-evidence-${r.id}`}
              variant="outline"
              label={t('damage.addMyAccount')}
              disabled={!hasEvidence}
              onPress={() => act.mutate({ path: 'evidence', body: evidenceBody(), message: t('damage.done.evidence') })}
            />
          </View>
        ) : (
          <Button testID={`damage-reply-${r.id}`} variant="secondary" label={t('damage.reply')} onPress={() => setOpen(true)} />
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.sm },
  row: { gap: space.xs, paddingVertical: space.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
  muted: { color: c.textMuted },
  answer: { gap: space.sm, marginTop: space.sm },
});
