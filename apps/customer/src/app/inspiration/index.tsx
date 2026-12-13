// Pictures of other people's weddings — the step that comes before searching for a vendor.
//
// The gallery is public, so browsing needs no login; saving does. Only published pictures are ever
// returned by the API, and the screen has no way to ask for anything else: there is no draft flag
// in any request it makes.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { FlashList } from '@shopify/flash-list';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type InspirationItem } from '../../lib/api';
import { keys } from '../../lib/queryClient';
import { c, radius, space } from '../../lib/theme';
import { useLayout } from '../../hooks/useLayout';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { TextField } from '../../components/Form';
import { Screen, ScreenHeader } from '../../components/Screen';
import { Bone, SkeletonGroup } from '../../components/Skeleton';
import { EmptyState, ErrorState, isOffline, OfflineState } from '../../components/States';
import { useToast } from '../../components/Toast';
import { VendorImage } from '../../components/VendorImage';

const GAP = 12;

export default function InspirationScreen() {
  const { t } = useTranslation();
  const { gridColumns, gutter, width } = useLayout();
  const qc = useQueryClient();
  const toast = useToast();

  const [category, setCategory] = useState<string | undefined>();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');

  // Debounced: one request when the typing stops, not one per keystroke.
  useEffect(() => {
    const id = setTimeout(() => setSearch(typed.trim()), 350);
    return () => clearTimeout(id);
  }, [typed]);

  const categories = useQuery({ queryKey: keys.inspirationCategories, queryFn: api.inspirationCategories });
  const gallery = useInfiniteQuery({
    queryKey: keys.inspiration(category, search),
    queryFn: ({ pageParam }) => api.inspiration({ category, q: search || undefined, page: pageParam }),
    initialPageParam: 1,
    // The server says whether there is more; the client never guesses from a page being full.
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length + 1 : undefined),
  });

  const save = useMutation({
    mutationFn: (item: InspirationItem) => api.saveInspiration(item.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.savedInspiration });
      toast.show('success', t('inspiration.saved'));
    },
    // Saving needs a login; the client turns a 401 into the session flow, so anything reaching here
    // is a real failure worth naming.
    onError: () => toast.show('error', t('errors.SERVER')),
  });

  const contentWidth = Math.min(width, 760) - gutter * 2;
  const cardWidth = Math.floor((contentWidth + GAP) / gridColumns - GAP);

  const renderItem = useCallback(
    ({ item }: { item: InspirationItem }) => (
      <View style={{ width: cardWidth, marginBottom: GAP }}>
        <Card
          item={item}
          width={cardWidth}
          onSave={() => save.mutate(item)}
          onOpen={() => router.navigate(`/inspiration/${item.id}`)}
        />
      </View>
    ),
    [cardWidth, save],
  );

  const items = gallery.data?.pages.flatMap((p) => p.items) ?? [];

  let body;
  if (gallery.isPending) {
    body = (
      <SkeletonGroup>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP }}>
          {[0, 1, 2, 3].map((i) => <Bone key={i} width={cardWidth} height={cardWidth} round={radius.lg} />)}
        </View>
      </SkeletonGroup>
    );
  } else if (gallery.error) {
    body = isOffline(gallery.error)
      ? <OfflineState onRetry={() => void gallery.refetch()} />
      : <ErrorState error={gallery.error} onRetry={() => void gallery.refetch()} />;
  } else if (items.length === 0) {
    body = (
      <EmptyState
        icon="searchEmpty"
        title={search ? t('inspiration.noResults', { q: search }) : t('inspiration.empty')}
        body={t('inspiration.emptyBody')}
      />
    );
  } else {
    body = (
      <FlashList
        data={items}
        keyExtractor={(i) => i.id}
        numColumns={gridColumns}
        renderItem={renderItem}
        // One more page when the end comes into view, rather than a button nobody presses.
        onEndReachedThreshold={0.4}
        onEndReached={() => { if (gallery.hasNextPage && !gallery.isFetchingNextPage) void gallery.fetchNextPage(); }}
        ListFooterComponent={gallery.isFetchingNextPage ? <Bone height={40} round={radius.md} /> : null}
      />
    );
  }

  return (
    <Screen>
      <ScreenHeader
        title={t('inspiration.title')}
        right={<Button label={t('inspiration.savedTitle')} variant="ghost" size="md" onPress={() => router.navigate('/inspiration/saved')} />}
      />

      <TextField
        label={t('inspiration.search')}
        value={typed}
        onChangeText={setTyped}
        returnKeyType="search"
        autoCorrect={false}
      />

      <View style={styles.chips}>
        <Button
          label={t('inspiration.all')}
          size="md"
          variant={category === undefined ? 'primary' : 'outline'}
          onPress={() => setCategory(undefined)}
        />
        {(categories.data?.items ?? []).map((cat) => (
          <Button
            key={cat.id}
            label={cat.name}
            size="md"
            variant={category === cat.key ? 'primary' : 'outline'}
            onPress={() => setCategory(cat.key === category ? undefined : cat.key)}
          />
        ))}
      </View>

      {body}
    </Screen>
  );
}

function Card({ item, width, onSave, onOpen }: { item: InspirationItem; width: number; onSave: () => void; onOpen: () => void }) {
  const { t } = useTranslation();
  const height = useMemo(
    // Keep the picture's own shape rather than cropping everything to a square, within reason.
    () => Math.round(width * Math.min(1.4, Math.max(0.6, item.height / item.width))),
    [width, item.height, item.width],
  );
  return (
    <Pressable style={styles.card} onPress={onOpen} accessibilityRole="button" accessibilityLabel={item.title}>
      {/* The gallery row carries exactly a MediaRef, so the app's own image component — blurhash
          placeholder, Cloudinary sizing, category fallback — is reused rather than a bare <Image>. */}
      <VendorImage media={{ publicId: item.publicId, width: item.width, height: item.height, blurhash: item.blurhash }} icon="decor" width={width} height={height} />
      <View style={{ padding: space.sm, gap: 4 }}>
        <AppText size="sm" numberOfLines={2}>{item.title}</AppText>
        {item.tags.length > 0 && (
          <AppText size="xs" color={c.textMuted} numberOfLines={1}>{item.tags.join(' · ')}</AppText>
        )}
        <Button label={t('inspiration.save')} variant="outline" size="md" icon="heart" onPress={onSave} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginVertical: space.sm },
  card: { backgroundColor: c.surface, borderRadius: radius.lg, overflow: 'hidden' },
});
