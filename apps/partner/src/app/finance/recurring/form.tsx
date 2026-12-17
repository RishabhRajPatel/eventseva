import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, todayIst, type ExpenseCategory, type PaymentMethod } from '@eventseva/app-shared';
import { errorText } from '../../../lib/errors';
import { confirm } from '../../../lib/confirm';
import {
  EXPENSE_CATEGORIES, invalidateFinance, paiseFromRupees, PAYMENT_METHODS, useRecurring, useSaveRecurring, useStopRecurring,
} from '../../../lib/finance';
import { toast } from '../../../lib/toast';
import { c, space } from '../../../lib/theme';
import { useLang } from '../../../hooks/useLang';
import { Button } from '../../../components/Button';
import { Card, CardHeader } from '../../../components/Card';
import { ChoiceChip } from '../../../components/Chip';
import { Field } from '../../../components/Field';
import { Notice } from '../../../components/Notice';
import { Screen } from '../../../components/Screen';
import { Txt } from '../../../components/Txt';

/** Every day a month can have. One of 31 is a thing to tap, not to type. */
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/** The first of this month, or of a month after it. */
const monthStart = (monthsAhead: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + monthsAhead);
  return d.toISOString().slice(0, 10);
};

const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));

/**
 * Setting up a cost that repeats — the godown rent, the loan instalment, the shop's phone bill.
 *
 * **This form writes an instruction, not an expense.** On the day it names, the server writes an
 * ordinary row in the expense book, and that row is what the profit figure reads. So nothing here
 * works out what anything will come to: the only arithmetic on the screen is rupees into paise,
 * which is the same conversion the one-off expense form does.
 *
 * Changing a schedule changes what happens next. The months it has already written are ordinary
 * expenses in a book the vendor can correct one at a time, and this screen deliberately offers no
 * way to reach back into them — a cost that changes after a month's profit has been read is the
 * thing the book's append-only history exists to prevent.
 */
export default function RecurringFormScreen() {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const editing = !!id;

  // The list is already in the cache when this is opened from it; opened cold, the query fills in
  // and the effect below catches up.
  const list = useRecurring();
  const existing = id ? list.data?.items.find((r) => r.id === id) : undefined;

  const [category, setCategory] = useState<ExpenseCategory | null>(null);
  const [amount, setAmount] = useState('');
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [startsOn, setStartsOn] = useState(monthStart(0));
  const [endsOn, setEndsOn] = useState('');
  const [payee, setPayee] = useState('');
  const [note, setNote] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [submitted, setSubmitted] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!existing || loaded) return;
    setCategory(existing.category);
    setAmount((existing.amountPaise / 100).toString());
    setDayOfMonth(existing.dayOfMonth);
    setStartsOn(existing.startsOn);
    setEndsOn(existing.endsOn ?? '');
    setPayee(existing.payee ?? '');
    setNote(existing.note ?? '');
    setMethod(existing.paymentMethod);
    setLoaded(true);
  }, [existing, loaded]);

  const paise = paiseFromRupees(amount);
  const badStart = !isDay(startsOn);
  const badEnd = endsOn.length > 0 && (!isDay(endsOn) || endsOn < startsOn);
  const save = useSaveRecurring(id);
  const stop = useStopRecurring();
  const stopped = editing && existing && !existing.isActive;

  const submit = () => {
    setSubmitted(true);
    if (!category || paise === null || badStart || badEnd) return;
    save.mutate(
      {
        category,
        amountPaise: paise,
        dayOfMonth,
        startsOn,
        // An empty box is "until I stop it", and on a change it has to say so out loud: left out,
        // a PATCH would quietly keep an end date the vendor has just cleared.
        endsOn: endsOn ? endsOn : null,
        payee: payee.trim() || undefined,
        note: note.trim() || undefined,
        paymentMethod: method,
      },
      {
        onSuccess: () => {
          invalidateFinance(qc);
          toast.success(t('finance.recurring.saved'));
          router.back();
        },
        onError: (e) => toast.error(errorText(t, e)),
      },
    );
  };

  const askStop = async () => {
    const ok = await confirm({
      title: t('finance.recurring.stopTitle'),
      body: t('finance.recurring.stopBody', { amount: rupees(existing?.amountPaise ?? paise ?? 0) }),
      confirmLabel: t('finance.recurring.stop'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok || !id) return;
    stop.mutate(id, {
      onSuccess: () => {
        invalidateFinance(qc);
        toast.success(t('finance.recurring.stopped'));
        router.back();
      },
      onError: (e) => toast.error(errorText(t, e)),
    });
  };

  return (
    <Screen
      back
      scroll
      title={t(editing ? 'finance.recurring.edit' : 'finance.recurring.add')}
      testID="recurring-form"
      footer={<Button testID="recurring-save" label={t(editing ? 'common.save' : 'finance.recurring.add')} loading={save.isPending} onPress={submit} />}
    >
      <View style={{ gap: space.lg }}>
        <Card>
          <CardHeader title={t('finance.expenses.whatFor')} />
          <View style={styles.chips}>
            {EXPENSE_CATEGORIES.map((k) => (
              <ChoiceChip key={k} testID={`pick-category-${k}`} label={t(`finance.category.${k}`)} selected={category === k} onPress={() => setCategory(k)} />
            ))}
          </View>
          {submitted && !category ? (
            <Txt size="sm" color={c.danger} testID="category-error">
              {t('finance.expenses.categoryNeeded')}
            </Txt>
          ) : null}
        </Card>

        <Card>
          <Field
            testID="recurring-amount"
            label={t('finance.recurring.amount')}
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            prefix="₹"
            maxLength={11}
            error={submitted && paise === null ? t('finance.expenses.amountNeeded') : null}
          />

          {/* One of thirty-one is tapped, never typed. */}
          <Txt variant="bold" size="sm">
            {t('finance.recurring.day')}
          </Txt>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dayRow}>
            {DAYS.map((d) => (
              <ChoiceChip key={d} testID={`pick-day-${d}`} label={String(d)} selected={dayOfMonth === d} onPress={() => setDayOfMonth(d)} />
            ))}
          </ScrollView>
          {/* The 31st of February does not exist, and the server moves it rather than skipping it. */}
          {dayOfMonth > 28 ? (
            <Txt size="sm" color={c.textMuted} testID="short-month-note">
              {t('finance.recurring.shortMonth')}
            </Txt>
          ) : null}
        </Card>

        <Card>
          <CardHeader title={t('finance.recurring.fromWhen')} />
          <View style={styles.chips}>
            <ChoiceChip testID="pick-start-this" label={t('finance.recurring.thisMonth')} selected={startsOn === monthStart(0)} onPress={() => setStartsOn(monthStart(0))} />
            <ChoiceChip testID="pick-start-next" label={t('finance.recurring.nextMonth')} selected={startsOn === monthStart(1)} onPress={() => setStartsOn(monthStart(1))} />
          </View>
          <Field
            testID="recurring-starts"
            label={t('finance.recurring.startsOn')}
            value={startsOn}
            onChangeText={setStartsOn}
            keyboardType="numbers-and-punctuation"
            maxLength={10}
            error={submitted && badStart ? t('finance.recurring.badDay') : null}
          />
          <Field
            testID="recurring-ends"
            label={`${t('finance.recurring.endsOn')} ${t('form.optional')}`}
            value={endsOn}
            onChangeText={setEndsOn}
            placeholder={t('finance.recurring.noEnd')}
            keyboardType="numbers-and-punctuation"
            maxLength={10}
            error={submitted && badEnd ? t('finance.recurring.endBeforeStart') : null}
          />
        </Card>

        <Card>
          <Field testID="recurring-payee" label={`${t('finance.expenses.payee')} ${t('form.optional')}`} value={payee} onChangeText={setPayee} maxLength={120} />
          <Field testID="recurring-note" label={`${t('finance.expenses.note')} ${t('form.optional')}`} value={note} onChangeText={setNote} multiline maxLength={300} />
          <CardHeader title={t('finance.expenses.method')} />
          <View style={styles.chips}>
            {PAYMENT_METHODS.map((m) => (
              <ChoiceChip key={m} testID={`pick-method-${m}`} label={t(`finance.expenses.methods.${m}`)} selected={method === m} onPress={() => setMethod(m)} />
            ))}
          </View>
        </Card>

        <Notice icon="clock">{t('finance.recurring.howItWorks')}</Notice>

        {/* What it has written so far, so "why is this in my book?" has an answer on this screen. */}
        {existing?.lastWrittenOn ? (
          <Notice icon="check" tone="success" testID="recurring-written">
            {t('finance.recurring.lastWritten', { day: formatDay(existing.lastWrittenOn, lang), n: existing.writtenCount ?? 0 })}
          </Notice>
        ) : null}

        {/* Only once the row has actually arrived, and never twice: a schedule already stopped has
            nothing left to stop, and the button would be asking for a 404. */}
        {editing && existing && !stopped ? (
          <Button kind="dangerOutline" testID="recurring-stop" label={t('finance.recurring.stop')} loading={stop.isPending} onPress={() => void askStop()} />
        ) : null}
        {stopped ? <Notice icon="clock" testID="recurring-stopped-note">{t('finance.recurring.stoppedNote')}</Notice> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  dayRow: { gap: space.sm, paddingVertical: space.sm },
});
