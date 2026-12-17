import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { formatDateTime, todayIst, type StockLine, type StockSummary } from '@eventseva/app-shared';
import { itemUnit, movementLabel, useStockSummary } from '../../lib/inventory';
import { c, radius, space } from '../../lib/theme';
import { useLang } from '../../hooks/useLang';
import { Card, CardHeader, Row } from '../../components/Card';
import { Notice } from '../../components/Notice';
import { Screen } from '../../components/Screen';
import { Segmented } from '../../components/Segmented';
import { EmptyInline, QueryView } from '../../components/States';
import { Txt } from '../../components/Txt';

/**
 * The moment the numbers describe. Stock is only ever five numbers *at a time*: a hundred chairs
 * with every one booked for Saturday are a hundred free chairs today, and none that day. Collapsing
 * the two into one figure would make the screen wrong on one of them, so the vendor picks.
 */
const WHEN = ['now', '7', '30'] as const;
type When = (typeof WHEN)[number];

const momentOf = (when: When) => {
  if (when === 'now') return null;
  const d = new Date(`${todayIst()}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() + Number(when));
  return d.toISOString();
};

/** "Stock": the whole yard in five numbers, what is running low, and what has moved lately. */
export default function StockScreen() {
  const { t } = useTranslation();
  const [when, setWhen] = useState<When>('now');
  const query = useStockSummary(momentOf(when));

  return (
    <Screen
      back
      scroll
      title={t('stock.title')}
      testID="stock"
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
    >
      <View style={{ paddingBottom: space.lg }}>
        <Segmented
          options={WHEN.map((k) => ({ key: k, label: k === 'now' ? t('stock.now') : t('stock.inDays', { n: Number(k) }) }))}
          value={when}
          onChange={setWhen}
        />
      </View>
      <QueryView query={query}>{(s) => <Dashboard s={s} when={when} />}</QueryView>
    </Screen>
  );
}

function Dashboard({ s, when }: { s: StockSummary; when: When }) {
  const { t } = useTranslation();
  const lang = useLang();
  const { totals } = s;

  if (!totals.items) {
    return (
      <EmptyInline icon="tent" text={t('stock.noItems')} />
    );
  }

  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.hero}>
        <Txt size="sm" color={c.white}>{t('stock.available')}</Txt>
        <Txt variant="bold" size="hero" color={c.white} testID="stock-available" style={{ lineHeight: 40 }}>
          {totals.availableQty}
        </Txt>
        <Txt size="sm" color={c.white}>{t('stock.ofTotal', { n: totals.totalQty })}</Txt>
      </View>

      {/* The equation, as four tiles the vendor can add up against the hero number above. */}
      <View style={styles.tiles}>
        <Tile value={totals.bookedQty} label={t('stock.booked')} bg={c.lilac} fg={c.text} testID="stock-booked" />
        <Tile value={totals.outQty} label={t('stock.out')} bg={c.peach} fg={c.onWarning} testID="stock-out" />
      </View>
      <View style={styles.tiles}>
        <Tile value={totals.damagedQty} label={t('stock.damaged')} bg={c.dangerBg} fg={c.onDanger} testID="stock-damaged" />
        <Tile value={totals.maintenanceQty} label={t('stock.maintenance')} bg={c.mint} fg={c.onSuccess} testID="stock-maintenance" />
      </View>

      <Card>
        <CardHeader title={t('stock.utilisationTitle')} />
        <Row first>
          <Txt size="md">{t('stock.inUse')}</Txt>
          <Txt variant="bold" size="md" testID="stock-utilisation">{t('stock.percent', { n: totals.utilisationPercent })}</Txt>
        </Row>
        <Row>
          <Txt size="md">{t('stock.usable')}</Txt>
          <Txt size="md">{totals.usableQty}</Txt>
        </Row>
        <Row>
          <Txt size="sm" color={c.textMuted} style={{ flex: 1 }}>{t('stock.peakAhead')}</Txt>
          <Txt size="sm" color={c.textMuted} testID="stock-peak">
            {t('stock.peakAheadValue', { n: totals.peakAheadQty, percent: totals.peakAheadPercent })}
          </Txt>
        </Row>
      </Card>

      {/* Saying which moment these numbers are true of, so the vendor is never left guessing whether
          "available" meant today or the day of the function. */}
      <Notice icon="clock">{when === 'now' ? t('stock.asOfNow') : t('stock.asOf', { when: formatDateTime(s.asOf, lang) })}</Notice>

      {s.oversold.length ? (
        <Card testID="stock-oversold">
          <CardHeader title={t('stock.oversoldTitle')} />
          {s.oversold.map((x, i) => (
            <Line key={x.id} line={x} first={i === 0} right={t('stock.shortBy', { n: x.shortBy })} tone={c.danger} />
          ))}
        </Card>
      ) : null}

      <Card>
        <CardHeader title={t('stock.lowTitle')} />
        {s.lowStock.length === 0 ? (
          <EmptyInline icon="dashboard" text={t('stock.noneLow')} />
        ) : (
          s.lowStock.map((x, i) => (
            <Line key={x.id} line={x} first={i === 0} right={t('stock.freeOf', { free: x.availableNow, total: x.totalQty })} tone={c.danger} />
          ))
        )}
      </Card>

      {s.committedAhead.length ? (
        <Card testID="stock-ahead">
          <CardHeader title={t('stock.aheadTitle')} />
          {s.committedAhead.map((x, i) => (
            <Line key={x.id} line={x} first={i === 0} right={t('stock.aheadValue', { n: x.peakCommitted, spare: x.spareAtPeak })} />
          ))}
        </Card>
      ) : null}

      {s.attention.length ? (
        <Card testID="stock-attention">
          <CardHeader title={t('stock.attentionTitle')} />
          {s.attention.map((x, i) => (
            <Line
              key={x.id}
              line={x}
              first={i === 0}
              right={[
                x.damagedQty ? t('stock.nDamaged', { n: x.damagedQty }) : '',
                x.maintenanceQty ? t('stock.nMaintenance', { n: x.maintenanceQty }) : '',
                x.condition === 'needs_repair' ? t('inventory.condition.needs_repair') : '',
              ].filter(Boolean).join(' · ')}
            />
          ))}
        </Card>
      ) : null}

      <Card>
        <CardHeader title={t('stock.recentTitle')} />
        {s.recent.length === 0 ? (
          <EmptyInline icon="dashboard" text={t('stock.noMovements')} />
        ) : (
          s.recent.map((m, i) => (
            <Row key={m.id} first={i === 0} testID={`stock-move-${m.id}`}>
              <View style={{ flex: 1 }}>
                <Txt size="sm" numberOfLines={1}>{m.itemName}</Txt>
                <Txt size="xs" color={c.textMuted}>{movementLabel(t, m)}</Txt>
              </View>
              <Txt size="xs" color={c.textMuted}>{formatDateTime(m.at, lang)}</Txt>
            </Row>
          ))
        )}
      </Card>
    </View>
  );
}

function Tile({ value, label, bg, fg, testID }: { value: number; label: string; bg: string; fg: string; testID: string }) {
  return (
    <View style={[styles.tile, { backgroundColor: bg }]}>
      <Txt variant="bold" size="xl" color={fg} testID={testID}>{value}</Txt>
      <Txt size="sm" color={fg}>{label}</Txt>
    </View>
  );
}

/** One item in a dashboard list; tapping it opens the item, which is where stock can be moved. */
function Line({ line, first, right, tone }: { line: StockLine; first: boolean; right: string; tone?: string }) {
  const { t } = useTranslation();
  return (
    <Row first={first} testID={`stock-item-${line.id}`} onPress={() => router.push(`/inventory/${line.id}`)}>
      <Txt size="md" numberOfLines={1} style={{ flexShrink: 1 }}>
        {line.name}
      </Txt>
      <Txt size="sm" color={tone ?? c.textMuted}>
        {right || itemUnit(t, line.unit)}
      </Txt>
    </Row>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: c.royal, borderRadius: radius.lg, padding: space.xl, gap: space.xs },
  tiles: { flexDirection: 'row', gap: space.md },
  tile: { flex: 1, borderRadius: radius.lg, padding: 14, gap: 2 },
});
