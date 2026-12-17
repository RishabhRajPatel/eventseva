// Ideas the customer kept, with the note they made about each.
//
// Saving is per-customer and the API enforces that: another customer's save cannot be read, edited
// or removed. The note is theirs too — it goes nowhere near the vendor.
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type SavedInspiration } from '../../lib/api';
import { keys } from '../../lib/queryClient';
import { c, radius, space } from '../../lib/theme';
import { useLayout } from '../../hooks/useLayout';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { TextField } from '../../components/Form';
import { Screen, ScreenHeader } from '../../components/Screen';
import { Sheet } from '../../components/Sheet';
import { Bone, SkeletonGroup } from '../../components/Skeleton';
import { EmptyState, ErrorState, isOffline, OfflineState } from '../../components/States';
import { useToast } from '../../components/Toast';
import { VendorImage } from '../../components/VendorImage';

export default function SavedInspirationScreen() {
  const { t } = useTranslation();
  const { gutter, width } = useLayout();
  const qc = useQueryClient();
  const toast = useToast();
  const [noting, setNoting] = useState<SavedInspiration | null>(null);

  const saved = useQuery({ queryKey: keys.savedInspiration, queryFn: () => api.savedInspiration() });

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: keys.savedInspiration });
  }, [qc]);

  const note = useMutation({
    mutationFn: (v: { id: string; note: string }) => api.saveInspiration(v.id, v.note),
    onSuccess: () => { refresh(); setNoting(null); toast.show('success', t('inspiration.saved')); },
    onError: () => toast.show('error', t('errors.SERVER')),
  });

  const unsave = useMutation({
    mutationFn: (id: string) => api.unsaveInspiration(id),
    onSuccess: refresh,
    onError: () => toast.show('error', t('errors.SERVER')),
  });

  const items = saved.data?.items ?? [];
  const cardWidth = Math.min(width, 760) - gutter * 2;

  let body;
  if (saved.isPending) {
    body = (
      <SkeletonGroup>
        {[0, 1, 2].map((i) => <Bone key={i} height={220} round={radius.lg} style={{ marginBottom: space.md }} />)}
      </SkeletonGroup>
    );
  } else if (saved.error) {
    body = isOffline(saved.error)
      ? <OfflineState onRetry={() => void saved.refetch()} />
      : <ErrorState error={saved.error} onRetry={() => void saved.refetch()} />;
  } else if (items.length === 0) {
    body = <EmptyState icon="heart" title={t('inspiration.savedEmpty')} body={t('inspiration.savedEmptyBody')} />;
  } else {
    body = (
      <View style={{ gap: space.md }}>
        {items.map((item) => (
          <View key={item.id} style={styles.card}>
            <VendorImage
              media={{ publicId: item.publicId, width: item.width, height: item.height, blurhash: item.blurhash }}
              icon="decor"
              width={cardWidth}
              height={Math.round(cardWidth * Math.min(1.2, Math.max(0.6, item.height / item.width)))}
            />
            <View style={{ padding: space.md, gap: space.xs }}>
              <AppText variant="bold" size="md">{item.title}</AppText>
              {item.note ? (
                <AppText size="sm" color={c.textMuted}>{item.note}</AppText>
              ) : null}
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button
                  label={item.note ? t('inspiration.note') : t('inspiration.addNote')}
                  variant="outline"
                  size="md"
                  onPress={() => setNoting(item)}
                />
                <Button
                  label={t('inspiration.unsave')}
                  variant="ghost"
                  size="md"
                  onPress={() => unsave.mutate(item.id)}
                />
              </View>
            </View>
          </View>
        ))}
      </View>
    );
  }

  return (
    <Screen scroll>
      <ScreenHeader title={t('inspiration.savedTitle')} />
      {body}
      <NoteSheet
        item={noting}
        busy={note.isPending}
        onClose={() => setNoting(null)}
        onSubmit={(text) => { if (noting) note.mutate({ id: noting.id, note: text }); }}
      />
    </Screen>
  );
}

function NoteSheet({
  item, busy, onClose, onSubmit,
}: { item: SavedInspiration | null; busy: boolean; onClose: () => void; onSubmit: (note: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');

  // Seed the box from whichever idea was opened, once per opening — the same key trick the other
  // sheets use, so typing is never overwritten while the sheet is up.
  const key = item?.id ?? 'none';
  useMemo(() => setText(item?.note ?? ''), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Sheet visible={item !== null} title={t('inspiration.note')} onClose={onClose}>
      <View style={{ gap: space.md }}>
        <TextField
          label={t('inspiration.note')}
          placeholder={t('inspiration.notePlaceholder')}
          value={text}
          onChangeText={setText}
          multiline
          autoFocus
        />
        <Button label={t('common.save')} loading={busy} disabled={busy} onPress={() => onSubmit(text.trim())} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: c.surface, borderRadius: radius.lg, overflow: 'hidden' },
});
