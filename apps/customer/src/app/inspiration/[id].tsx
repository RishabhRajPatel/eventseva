// One idea, full size, with the note the customer wants to keep against it.
//
// Public like the rest of the gallery: opening a picture needs no login. Saving does, and the save
// endpoint refuses an unpublished picture, so this screen cannot be used as a side door to a draft —
// a draft id simply 404s here, exactly as a deleted one would.
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { keys } from '../../lib/queryClient';
import { c, radius, space } from '../../lib/theme';
import { useLayout } from '../../hooks/useLayout';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { TextField } from '../../components/Form';
import { Screen, ScreenHeader } from '../../components/Screen';
import { Bone, SkeletonGroup } from '../../components/Skeleton';
import { ErrorState, isOffline, OfflineState } from '../../components/States';
import { useToast } from '../../components/Toast';
import { VendorImage } from '../../components/VendorImage';

export default function InspirationDetailScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const itemId = String(id);
  const { gutter, width } = useLayout();
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');

  const item = useQuery({
    queryKey: keys.inspirationItem(itemId),
    queryFn: () => api.inspirationItem(itemId),
    enabled: !!itemId,
  });

  const save = useMutation({
    mutationFn: () => api.saveInspiration(itemId, note.trim() || undefined),
    onSuccess: () => {
      // The saved list is a different query; without this it would still show the old note.
      void qc.invalidateQueries({ queryKey: keys.savedInspiration });
      toast.show('success', t('inspiration.saved'));
    },
    onError: () => toast.show('error', t('errors.SERVER')),
  });

  const imageWidth = Math.min(width, 760) - gutter * 2;
  const imageHeight = useMemo(
    () => (item.data ? Math.round(imageWidth * Math.min(1.4, Math.max(0.6, item.data.height / item.data.width))) : 240),
    [imageWidth, item.data],
  );

  let body;
  if (item.isPending) {
    body = (
      <SkeletonGroup>
        <Bone height={260} round={radius.lg} />
        <Bone height={20} style={{ marginTop: space.md }} />
      </SkeletonGroup>
    );
  } else if (item.error) {
    body = isOffline(item.error)
      ? <OfflineState onRetry={() => void item.refetch()} />
      : <ErrorState error={item.error} onRetry={() => void item.refetch()} />;
  } else if (item.data) {
    const picture = item.data;
    body = (
      <View style={{ gap: space.md }}>
        <VendorImage
          media={{ publicId: picture.publicId, width: picture.width, height: picture.height, blurhash: picture.blurhash }}
          icon="decor"
          mode="wide"
          width={imageWidth}
          height={imageHeight}
        />
        <AppText variant="bold" size="lg">{picture.title}</AppText>
        {picture.description ? <AppText size="sm" color={c.textMuted}>{picture.description}</AppText> : null}

        {picture.tags.length > 0 && (
          <View style={styles.tags}>
            {picture.tags.map((tag) => (
              <View key={tag} style={styles.tag}>
                <AppText size="xs" color={c.textMuted}>{tag}</AppText>
              </View>
            ))}
          </View>
        )}

        <TextField
          label={t('inspiration.note')}
          placeholder={t('inspiration.notePlaceholder')}
          value={note}
          onChangeText={setNote}
          multiline
        />
        <Button label={t('inspiration.save')} icon="heart" loading={save.isPending} onPress={() => save.mutate()} />
      </View>
    );
  }

  return (
    <Screen scroll>
      <ScreenHeader title={t('inspiration.details')} />
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  tag: { backgroundColor: c.selectedBg, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4 },
});
