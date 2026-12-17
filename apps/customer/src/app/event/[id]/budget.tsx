// The budget for one event: what was planned, what it came to, and what is still owed.
//
// Every figure on this screen is the server's. The expense list below the totals is *not* added up
// here — `actualPaise`, `pendingPaise`, `remainingPaise` and `overBudget` all come down computed,
// because a total the phone works out is a total the phone can get wrong while the API is the thing
// a vendor will be paid against.
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { rupees } from '@eventseva/app-shared';
import { api, type BudgetSummary, type Expense } from '../../../lib/api';
import { keys } from '../../../lib/queryClient';
import { c, radius, space } from '../../../lib/theme';
import { AppText } from '../../../components/AppText';
import { Button } from '../../../components/Button';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { TextField } from '../../../components/Form';
import type { SignedPhoto } from '@eventseva/app-shared';
import { LicencePhotoError, pickAndUploadAnswerPhoto } from '../../../lib/licencePhoto';
import { Screen, ScreenHeader } from '../../../components/Screen';
import { Sheet } from '../../../components/Sheet';
import { Bone, SkeletonGroup } from '../../../components/Skeleton';
import { EmptyState, ErrorState, isOffline, OfflineState } from '../../../components/States';
import { useToast } from '../../../components/Toast';

/** Rupees in the box, paise on the wire — the user never types a paise amount. */
const toPaise = (text: string): number | undefined => {
  const n = Number(String(text).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
};
const toRupeeText = (paise: number | null | undefined) => (paise == null ? '' : String(paise / 100));

export default function BudgetScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const eventId = String(id);
  const qc = useQueryClient();
  const toast = useToast();

  const budget = useQuery({ queryKey: keys.budget(eventId), queryFn: () => api.budget(eventId), enabled: !!eventId });
  const expenses = useQuery({ queryKey: keys.expenses(eventId), queryFn: () => api.expenses(eventId), enabled: !!eventId });

  const [editing, setEditing] = useState<Expense | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingCategory, setAddingCategory] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Expense | null>(null);

  // The budget totals and the expense list are two queries over the same rows, so a write has to
  // refresh both or the header disagrees with the list under it.
  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: keys.budget(eventId) });
    void qc.invalidateQueries({ queryKey: keys.expenses(eventId) });
  }, [qc, eventId]);

  const save = useMutation({
    mutationFn: (v: { expense: Expense | null; body: Parameters<typeof api.addExpense>[1] }) =>
      v.expense ? api.updateExpense(v.expense.id, v.body) : api.addExpense(eventId, v.body),
    onSuccess: () => { refresh(); setAdding(false); setEditing(null); toast.show('success', t('budget.saved')); },
    onError: (e) => toast.show('error', paidTooMuchError(e) ? t('budget.paidTooMuch') : t('errors.SERVER')),
  });

  const addCategory = useMutation({
    mutationFn: (body: { name: string; limitPaise?: number }) => api.addBudgetCategory(eventId, body),
    onSuccess: () => { refresh(); setAddingCategory(false); toast.show('success', t('budget.saved')); },
    // The API refuses a second heading of the same name; say that rather than a generic failure.
    onError: (e) => toast.show('error', (e as { code?: string })?.code === 'CATEGORY_EXISTS' ? t('budget.categoryExists') : t('errors.SERVER')),
  });

  const remove = useMutation({
    mutationFn: (expense: Expense) => api.deleteExpense(expense.id),
    onSuccess: () => { refresh(); setConfirmDelete(null); toast.show('success', t('budget.removed')); },
    onError: (e) => toast.show('error', paidTooMuchError(e) ? t('budget.paidTooMuch') : t('errors.SERVER')),
  });

  const items = expenses.data?.items ?? [];
  const pending = budget.isPending || expenses.isPending;
  const error = budget.error ?? expenses.error;

  let body;
  if (pending) {
    body = (
      <SkeletonGroup>
        <Bone height={120} round={radius.lg} />
        <Bone height={80} round={radius.lg} style={{ marginTop: space.md }} />
        <Bone height={200} round={radius.lg} style={{ marginTop: space.md }} />
      </SkeletonGroup>
    );
  } else if (error) {
    body = isOffline(error)
      ? <OfflineState onRetry={() => { void budget.refetch(); void expenses.refetch(); }} />
      : <ErrorState error={error} onRetry={() => { void budget.refetch(); void expenses.refetch(); }} />;
  } else if (budget.data) {
    body = (
      <View style={{ gap: space.lg }}>
        <Totals data={budget.data} />
        <Categories data={budget.data} onAdd={() => setAddingCategory(true)} />
        <View style={{ gap: space.sm }}>
          <AppText variant="bold" size="lg">{t('budget.expenses')}</AppText>
          {items.length === 0 ? (
            <EmptyState icon="other" title={t('budget.noExpenses')} body={t('budget.noExpensesBody')} compact />
          ) : (
            items.map((e) => (
              <ExpenseRow
                key={e.id}
                expense={e}
                onEdit={() => setEditing(e)}
                onDelete={() => setConfirmDelete(e)}
              />
            ))
          )}
          <Button label={t('budget.addExpense')} onPress={() => setAdding(true)} />
        </View>
      </View>
    );
  }

  return (
    <Screen scroll>
      <ScreenHeader title={t('budget.title')} />
      {body}

      <ExpenseSheet
        visible={adding || editing !== null}
        expense={editing}
        categories={budget.data?.categories ?? []}
        busy={save.isPending}
        onClose={() => { setAdding(false); setEditing(null); }}
        onSubmit={(b) => save.mutate({ expense: editing, body: b })}
      />

      <CategorySheet
        visible={addingCategory}
        busy={addCategory.isPending}
        onClose={() => setAddingCategory(false)}
        onSubmit={(body) => addCategory.mutate(body)}
      />

      <ConfirmDialog
        visible={confirmDelete !== null}
        title={t('budget.deleteConfirm')}
        confirmLabel={t('budget.delete')}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => { if (confirmDelete) remove.mutate(confirmDelete); }}
      />
    </Screen>
  );
}

/** Straight from the API: nothing on this card is computed on the phone. */
function Totals({ data }: { data: BudgetSummary }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.card, data.overBudget && styles.cardOver]}>
      <AppText size="sm" color={c.textMuted}>{t('budget.spent')}</AppText>
      <AppText variant="bold" size="xxl">{rupees(data.actualPaise)}</AppText>

      {data.budgetPaise === null ? (
        <AppText size="sm" color={c.textMuted}>{t('budget.setBudget')}</AppText>
      ) : data.overBudget ? (
        <AppText size="sm" color={c.warningText}>
          {t('budget.overBy', { amount: rupees(Math.abs(data.remainingPaise ?? 0)) })}
        </AppText>
      ) : (
        <AppText size="sm" color={c.successText}>
          {t('budget.remaining')}: {rupees(data.remainingPaise ?? 0)}
        </AppText>
      )}

      <View style={styles.statRow}>
        <Stat label={t('budget.estimated')} value={rupees(data.estimatedPaise)} />
        <Stat label={t('budget.paid')} value={rupees(data.paidPaise)} />
        <Stat label={t('budget.pending')} value={rupees(data.pendingPaise)} />
      </View>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <AppText size="xs" color={c.textMuted}>{label}</AppText>
      <AppText variant="bold" size="md">{value}</AppText>
    </View>
  );
}

function Categories({ data, onAdd }: { data: BudgetSummary; onAdd: () => void }) {
  const { t } = useTranslation();
  if (data.categories.length === 0) {
    return (
      <EmptyState
        icon="other"
        title={t('budget.noCategories')}
        body={t('budget.noCategoriesBody')}
        compact
        actions={<Button label={t('budget.addCategory')} variant="outline" size="md" onPress={onAdd} />}
      />
    );
  }
  return (
    <View style={{ gap: space.sm }}>
      <AppText variant="bold" size="lg">{t('budget.categories')}</AppText>
      {data.categories.map((cat) => (
        <View key={cat.id} style={styles.row}>
          <View style={{ flex: 1 }}>
            <AppText size="md">{cat.name}</AppText>
            <AppText size="xs" color={c.textMuted}>
              {cat.limitPaise === null ? t('budget.noLimit') : t('budget.limitOf', { amount: rupees(cat.limitPaise) })}
              {' · '}
              {t('budget.linesCount', { count: cat.lines })}
            </AppText>
          </View>
          <AppText variant="bold" size="md" color={cat.overBudget ? c.warningText : c.text}>
            {rupees(cat.actualPaise)}
          </AppText>
        </View>
      ))}
      <Button label={t('budget.addCategory')} variant="outline" size="md" onPress={onAdd} />
    </View>
  );
}

/** A heading and, if the customer wants one, a cap for it. */
function CategorySheet({
  visible, busy, onClose, onSubmit,
}: { visible: boolean; busy: boolean; onClose: () => void; onSubmit: (body: { name: string; limitPaise?: number }) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [limit, setLimit] = useState('');

  useMemo(() => { setName(''); setLimit(''); }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Sheet visible={visible} title={t('budget.addCategory')} onClose={onClose}>
      <View style={{ gap: space.md }}>
        <TextField label={t('budget.categoryName')} value={name} onChangeText={setName} autoFocus />
        <TextField label={t('budget.categoryLimit')} value={limit} onChangeText={setLimit} keyboardType="numeric" />
        <Button
          label={t('common.save')}
          disabled={name.trim().length === 0 || busy}
          loading={busy}
          onPress={() => onSubmit({ name: name.trim(), limitPaise: toPaise(limit) || undefined })}
        />
      </View>
    </Sheet>
  );
}

function ExpenseRow({ expense, onEdit, onDelete }: { expense: Expense; onEdit: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  const owed = Math.max(0, expense.actualPaise - expense.paidPaise);
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <AppText size="md">{expense.title}</AppText>
        <AppText size="xs" color={c.textMuted}>
          {expense.categoryName ?? t('budget.uncategorised')}
          {expense.spentOn ? ` · ${expense.spentOn}` : ''}
          {expense.fromBooking ? ` · ${t('budget.fromBooking')}` : ''}
        </AppText>
        {owed > 0 && (
          <AppText size="xs" color={c.warningText}>{t('budget.pending')}: {rupees(owed)}</AppText>
        )}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4 }}>
        <AppText variant="bold" size="md">{rupees(expense.actualPaise)}</AppText>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {/*
            Renaming a booking's line IS allowed by the API — only its amounts are refused, and the
            sheet locks those. Hiding the whole control would conceal a feature that works.
            Deleting one is genuinely refused (404): the line goes when the booking does.
          */}
          <Button label={t('budget.editExpense')} variant="ghost" onPress={onEdit} />
          {!expense.fromBooking && <Button label={t('budget.delete')} variant="ghost" onPress={onDelete} />}
        </View>
      </View>
    </View>
  );
}

function ExpenseSheet({
  visible, expense, categories, busy, onClose, onSubmit,
}: {
  visible: boolean;
  expense: Expense | null;
  categories: BudgetSummary['categories'];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: {
    title: string; categoryId?: string; estimatedPaise?: number; actualPaise?: number; paidPaise?: number; note?: string;
    receipt?: SignedPhoto | null;
  }) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [estimated, setEstimated] = useState('');
  const [actual, setActual] = useState('');
  const [paid, setPaid] = useState('');
  const [categoryId, setCategoryId] = useState<string | undefined>();
  /**
   * `undefined` leaves whatever is on the row alone, a photo replaces it, `null` takes it off —
   * the same three-way the API takes, so the form never has to guess what "no change" means.
   */
  const [receipt, setReceipt] = useState<SignedPhoto | null | undefined>();
  const [attaching, setAttaching] = useState(false);
  const [receiptProblem, setReceiptProblem] = useState<string | null>(null);

  // Fill the form from whatever is being edited, once per opening.
  const key = `${visible}:${expense?.id ?? 'new'}`;
  useMemo(() => {
    setTitle(expense?.title ?? '');
    setEstimated(toRupeeText(expense?.estimatedPaise));
    setActual(toRupeeText(expense?.actualPaise));
    setPaid(toRupeeText(expense?.paidPaise));
    setCategoryId(expense?.categoryId ?? undefined);
    setReceipt(undefined);
    setReceiptProblem(null);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the row holds, unless this opening has changed it.
  const hasReceipt = receipt === undefined ? !!expense?.receiptPhotoId : receipt !== null;

  async function attachReceipt() {
    if (attaching) return;
    setReceiptProblem(null);
    setAttaching(true);
    try {
      const photo = await pickAndUploadAnswerPhoto();
      if (photo) setReceipt({ publicId: photo.publicId, version: photo.version, signature: photo.signature });
    } catch (e) {
      setReceiptProblem(e instanceof LicencePhotoError && e.code === 'FILE_TOO_BIG' ? t('budget.receiptTooBig') : t('budget.receiptFailed'));
    } finally {
      setAttaching(false);
    }
  }

  // The amounts on a booking's line are maintained from the booking itself; the server answers 409
  // if they are sent. Locking the three money fields says why, instead of letting the save fail.
  const moneyLocked = expense?.fromBooking === true;
  const paidPaise = toPaise(paid) ?? 0;
  const ceiling = Math.max(toPaise(actual) ?? 0, toPaise(estimated) ?? 0);
  // The API refuses this too; saying it here saves a round trip and explains itself in place.
  const paidTooMuch = paidPaise > ceiling;
  const canSave = title.trim().length > 0 && (moneyLocked || !paidTooMuch) && !busy;

  return (
    <Sheet visible={visible} title={expense ? t('budget.editExpense') : t('budget.addExpense')} onClose={onClose}>
      <View style={{ gap: space.md }}>
        <TextField label={t('budget.expenseTitle')} value={title} onChangeText={setTitle} autoFocus />
        <TextField label={t('budget.estimatedAmount')} value={estimated} onChangeText={setEstimated} keyboardType="numeric" editable={!moneyLocked} />
        <TextField label={t('budget.actualAmount')} value={actual} onChangeText={setActual} keyboardType="numeric" editable={!moneyLocked} />
        <TextField
          label={t('budget.paidAmount')}
          value={paid}
          onChangeText={setPaid}
          keyboardType="numeric"
          editable={!moneyLocked}
          error={paidTooMuch ? t('budget.paidTooMuch') : undefined}
        />
        {moneyLocked && (
          <AppText size="xs" color={c.textMuted}>{t('budget.fromBookingNote')}</AppText>
        )}
        {/* The slip the halwai gave you, kept with the line it is for. */}
        <View style={{ gap: space.xs }}>
          <Button
            testID="expense-receipt"
            label={hasReceipt ? t('budget.receiptReplace') : t('budget.receiptAttach')}
            variant="outline"
            icon="camera"
            disabled={attaching}
            onPress={attachReceipt}
          />
          {hasReceipt && (
            <Button testID="expense-receipt-remove" label={t('budget.receiptRemove')} variant="ghost" onPress={() => setReceipt(null)} />
          )}
          {receiptProblem ? <AppText size="xs" color={c.danger}>{receiptProblem}</AppText> : null}
        </View>
        {categories.length > 0 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
            {categories.map((cat) => (
              <Button
                key={cat.id}
                label={cat.name}
                variant={categoryId === cat.id ? 'primary' : 'outline'}
                onPress={() => setCategoryId(categoryId === cat.id ? undefined : cat.id)}
              />
            ))}
          </View>
        )}
        <Button
          label={t('common.save')}
          disabled={!canSave}
          loading={busy}
          onPress={() =>
            onSubmit(
              moneyLocked
                ? { title: title.trim(), categoryId, ...(receipt === undefined ? {} : { receipt }) }
                : {
                    title: title.trim(),
                    categoryId,
                    estimatedPaise: toPaise(estimated) ?? 0,
                    actualPaise: toPaise(actual) ?? 0,
                    paidPaise,
                    ...(receipt === undefined ? {} : { receipt }),
                  },
            )
          }
        />
      </View>
    </Sheet>
  );
}

/** The one error this screen can explain better than a generic message. */
const paidTooMuchError = (e: unknown) => (e as { code?: string })?.code === 'PAID_TOO_MUCH';

const styles = StyleSheet.create({
  card: { backgroundColor: c.surface, borderRadius: radius.lg, padding: space.lg, gap: 4 },
  cardOver: { borderWidth: 1, borderColor: c.warningText },
  statRow: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  stat: { flex: 1 },
  row: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    backgroundColor: c.surface, borderRadius: radius.md, padding: space.md,
  },
});
