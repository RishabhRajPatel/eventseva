import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { rupees, todayIst, type ExpenseCategory, type PaymentMethod } from '@eventseva/app-shared';
import { errorText } from '../../lib/errors';
import { confirm } from '../../lib/confirm';
import {
  EXPENSE_CATEGORIES, invalidateFinance, paiseFromRupees, PAYMENT_METHODS, useDeleteExpense, useExpenses, useSaveExpense,
} from '../../lib/finance';
import { toast } from '../../lib/toast';
import { c, space } from '../../lib/theme';
import { useEvidencePhotos } from '../../hooks/useEvidencePhotos';
import { Button } from '../../components/Button';
import { Card, CardHeader } from '../../components/Card';
import { ChoiceChip } from '../../components/Chip';
import { Field } from '../../components/Field';
import { Screen } from '../../components/Screen';
import { Txt } from '../../components/Txt';

/** A year back, the same window the book itself reads, so an edit always finds its row. */
const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/**
 * Writing down one cost, or correcting one.
 *
 * The amount is typed in rupees because that is what a bill says, and converted to paise before it
 * is sent — the server stores paise and has never been told a rupee figure. The day defaults to
 * today and can be moved back but not forward: `spent_on` is when the money left, and the server
 * refuses a day that has not happened.
 */
export default function ExpenseFormScreen() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const editing = !!id;

  // The book is already in the cache when this screen is opened from it, so editing does not need a
  // read of its own; opened cold (a deep link), the query fills in and the effect below catches up.
  const book = useExpenses(back(364), todayIst(), 'all');
  const existing = id ? book.data?.items.find((e) => e.id === id) : undefined;

  const [category, setCategory] = useState<ExpenseCategory | null>(null);
  const [amount, setAmount] = useState('');
  const [spentOn, setSpentOn] = useState(todayIst());
  const [payee, setPayee] = useState('');
  const [note, setNote] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [submitted, setSubmitted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { photos, uploading, add: addPhoto, full } = useEvidencePhotos();

  useEffect(() => {
    if (!existing || loaded) return;
    setCategory(existing.category);
    setAmount((existing.amountPaise / 100).toString());
    setSpentOn(existing.spentOn);
    setPayee(existing.payee ?? '');
    setNote(existing.note ?? '');
    setMethod(existing.paymentMethod);
    setLoaded(true);
  }, [existing, loaded]);

  const paise = paiseFromRupees(amount);
  const futureDay = spentOn > todayIst();
  const save = useSaveExpense(id);
  const remove = useDeleteExpense();

  const submit = () => {
    setSubmitted(true);
    if (!category || paise === null || futureDay) return;
    save.mutate(
      {
        category,
        amountPaise: paise,
        spentOn,
        payee: payee.trim() || undefined,
        note: note.trim() || undefined,
        paymentMethod: method,
        ...(photos.length ? { receipt: photos[photos.length - 1] } : {}),
      },
      {
        onSuccess: () => {
          invalidateFinance(qc);
          toast.success(t('finance.expenses.saved'));
          router.back();
        },
        onError: (e) => toast.error(errorText(t, e)),
      },
    );
  };

  const askRemove = async () => {
    const ok = await confirm({
      title: t('finance.expenses.removeTitle'),
      body: t('finance.expenses.removeBody', { amount: rupees(existing?.amountPaise ?? paise ?? 0) }),
      confirmLabel: t('finance.expenses.remove'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok || !id) return;
    remove.mutate(id, {
      onSuccess: () => {
        invalidateFinance(qc);
        toast.success(t('finance.expenses.removed'));
        router.back();
      },
      onError: (e) => toast.error(errorText(t, e)),
    });
  };

  return (
    <Screen
      back
      scroll
      title={t(editing ? 'finance.expenses.edit' : 'finance.expenses.add')}
      testID="expense-form"
      footer={<Button testID="expense-save" label={t(editing ? 'common.save' : 'finance.expenses.add')} loading={save.isPending} onPress={submit} />}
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
            testID="expense-amount"
            label={t('finance.expenses.amount')}
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            prefix="₹"
            maxLength={11}
            error={submitted && paise === null ? t('finance.expenses.amountNeeded') : null}
          />
          <Field
            testID="expense-day"
            label={t('finance.expenses.spentOn')}
            value={spentOn}
            onChangeText={setSpentOn}
            keyboardType="numbers-and-punctuation"
            maxLength={10}
            error={submitted && futureDay ? t('finance.expenses.spentOnFuture') : null}
          />
          <Field testID="expense-payee" label={`${t('finance.expenses.payee')} ${t('form.optional')}`} value={payee} onChangeText={setPayee} maxLength={120} />
          <Field testID="expense-note" label={`${t('finance.expenses.note')} ${t('form.optional')}`} value={note} onChangeText={setNote} multiline maxLength={300} />
        </Card>

        <Card>
          <CardHeader title={t('finance.expenses.method')} />
          <View style={styles.chips}>
            {PAYMENT_METHODS.map((m) => (
              <ChoiceChip key={m} testID={`pick-method-${m}`} label={t(`finance.expenses.methods.${m}`)} selected={method === m} onPress={() => setMethod(m)} />
            ))}
          </View>
          <Button
            kind="outline"
            icon="image"
            testID="expense-receipt"
            loading={uploading}
            disabled={full}
            label={photos.length ? t('finance.expenses.receiptAdded') : t('finance.expenses.receipt')}
            onPress={() => void addPhoto()}
          />
        </Card>

        {/* Only once the row is actually loaded. `editing` is true the moment the screen opens with
            an id, so offering Delete before the book has arrived let a vendor be asked "your profit
            will go back up by ₹0" — the fallback, not their money. */}
        {editing && existing ? (
          <Button kind="dangerOutline" testID="expense-delete" label={t('finance.expenses.remove')} loading={remove.isPending} onPress={() => void askRemove()} />
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
});
