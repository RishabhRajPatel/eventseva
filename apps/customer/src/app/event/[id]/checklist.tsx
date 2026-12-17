// The list on the back of the card: what still has to be arranged for one event.
//
// Counts come from the server (`done`, `pending`, `overdue`) rather than being folded here, for the
// same reason the budget totals do: overdue depends on today's date in India, and a phone with a
// wrong clock or a different timezone would quietly disagree with every reminder the backend sends.
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type ChecklistTask } from '../../../lib/api';
import { keys } from '../../../lib/queryClient';
import { c, radius, space } from '../../../lib/theme';
import { AppText } from '../../../components/AppText';
import { Button } from '../../../components/Button';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { TextField } from '../../../components/Form';
import { Icon } from '../../../components/Icon';
import { Screen, ScreenHeader } from '../../../components/Screen';
import { Sheet } from '../../../components/Sheet';
import { Bone, SkeletonGroup } from '../../../components/Skeleton';
import { EmptyState, ErrorState, isOffline, OfflineState } from '../../../components/States';
import { useToast } from '../../../components/Toast';

type Priority = 'low' | 'normal' | 'high';
const PRIORITIES: Priority[] = ['low', 'normal', 'high'];

/** Accepts what a person types and only sends a date the API will take. */
const asDate = (text: string) => (/^\d{4}-\d{2}-\d{2}$/.test(text.trim()) ? text.trim() : undefined);

export default function ChecklistScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const eventId = String(id);
  const qc = useQueryClient();
  const toast = useToast();

  const list = useQuery({ queryKey: keys.checklist(eventId), queryFn: () => api.checklist(eventId), enabled: !!eventId });

  const [editing, setEditing] = useState<ChecklistTask | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ChecklistTask | null>(null);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: keys.checklist(eventId) });
  }, [qc, eventId]);

  const fail = useCallback(() => toast.show('error', t('errors.SERVER')), [toast, t]);

  const seed = useMutation({
    mutationFn: () => api.seedChecklist(eventId),
    onSuccess: (r) => { refresh(); toast.show('success', t('checklist.starterAdded', { count: r.added })); },
    onError: fail,
  });

  const save = useMutation({
    mutationFn: (v: { task: ChecklistTask | null; body: { title: string; dueOn?: string; priority?: Priority; note?: string } }) =>
      v.task ? api.updateTask(v.task.id, v.body) : api.addTask(eventId, v.body),
    onSuccess: () => { refresh(); setAdding(false); setEditing(null); },
    onError: fail,
  });

  // Ticking is the most-used control on this screen, so it moves at once and only reconciles with
  // the server afterwards. A failure rolls the list back rather than leaving a lie on screen.
  const toggle = useMutation({
    mutationFn: (task: ChecklistTask) => api.updateTask(task.id, { done: !task.done }),
    onMutate: async (task) => {
      await qc.cancelQueries({ queryKey: keys.checklist(eventId) });
      const before = qc.getQueryData(keys.checklist(eventId));
      qc.setQueryData(keys.checklist(eventId), (old: typeof list.data) =>
        old
          ? {
              ...old,
              items: old.items.map((x) => (x.id === task.id ? { ...x, done: !x.done, overdue: x.done ? x.overdue : false } : x)),
              done: old.done + (task.done ? -1 : 1),
              pending: old.pending + (task.done ? 1 : -1),
            }
          : old,
      );
      return { before };
    },
    onError: (_e, _task, ctx) => { if (ctx?.before) qc.setQueryData(keys.checklist(eventId), ctx.before); fail(); },
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (task: ChecklistTask) => api.deleteTask(task.id),
    onSuccess: () => { refresh(); setConfirmDelete(null); },
    onError: fail,
  });

  const data = list.data;

  let body;
  if (list.isPending) {
    body = (
      <SkeletonGroup>
        <Bone height={60} round={radius.lg} />
        {[0, 1, 2, 3].map((i) => <Bone key={i} height={56} round={radius.md} style={{ marginTop: space.sm }} />)}
      </SkeletonGroup>
    );
  } else if (list.error) {
    body = isOffline(list.error)
      ? <OfflineState onRetry={() => void list.refetch()} />
      : <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  } else if (data) {
    body = (
      <View style={{ gap: space.md }}>
        <Progress done={data.done} total={data.total} overdue={data.overdue} />

        {data.total === 0 ? (
          <EmptyState
            icon="check"
            title={t('checklist.empty')}
            body={t('checklist.emptyBody')}
            actions={
              <View style={{ gap: space.sm }}>
                {data.canSeedStarter && (
                  <Button label={t('checklist.useStarter')} loading={seed.isPending} onPress={() => seed.mutate()} />
                )}
                <Button label={t('checklist.addTask')} variant="outline" onPress={() => setAdding(true)} />
              </View>
            }
          />
        ) : (
          <>
            {data.items.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onToggle={() => toggle.mutate(task)}
                onEdit={() => setEditing(task)}
                onDelete={() => setConfirmDelete(task)}
              />
            ))}
            <Button label={t('checklist.addTask')} onPress={() => setAdding(true)} />
          </>
        )}
      </View>
    );
  }

  return (
    <Screen scroll>
      <ScreenHeader title={t('checklist.title')} />
      {body}

      <TaskSheet
        visible={adding || editing !== null}
        task={editing}
        busy={save.isPending}
        onClose={() => { setAdding(false); setEditing(null); }}
        onSubmit={(b) => save.mutate({ task: editing, body: b })}
      />

      <ConfirmDialog
        visible={confirmDelete !== null}
        title={t('checklist.deleteConfirm')}
        confirmLabel={t('checklist.delete')}
        destructive
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => { if (confirmDelete) remove.mutate(confirmDelete); }}
      />
    </Screen>
  );
}

function Progress({ done, total, overdue }: { done: number; total: number; overdue: number }) {
  const { t } = useTranslation();
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <View style={styles.progressCard}>
      <View style={styles.progressTop}>
        <AppText variant="bold" size="lg">{t('checklist.progress', { done, total })}</AppText>
        {overdue > 0 && (
          <AppText size="sm" color={c.warningText}>{t('checklist.overdueCount', { count: overdue })}</AppText>
        )}
      </View>
      <View
        style={styles.track}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: total, now: done }}
      >
        <View style={[styles.fill, { width: `${pct}%` }]} />
      </View>
    </View>
  );
}

function TaskRow({
  task, onToggle, onEdit, onDelete,
}: { task: ChecklistTask; onToggle: () => void; onEdit: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.row, task.done && styles.rowDone]}>
      <Button
        label={task.done ? t('checklist.done') : t('checklist.pending')}
        variant={task.done ? 'secondary' : 'outline'}
        size="md"
        icon={task.done ? 'checkCircle' : 'check'}
        onPress={onToggle}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <AppText size="md" style={task.done ? styles.struck : undefined}>{task.title}</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' }}>
          {task.dueOn && (
            <AppText size="xs" color={task.overdue ? c.warningText : c.textMuted}>
              {task.overdue ? `${t('checklist.overdue')} · ` : ''}{task.dueOn}
            </AppText>
          )}
          {task.priority === 'high' && (
            <View style={styles.pill}>
              <Icon name="alert" size={12} color={c.warningText} />
              <AppText size="xs" color={c.warningText}>{t('checklist.priorityHigh')}</AppText>
            </View>
          )}
          {task.note ? <AppText size="xs" color={c.textMuted}>{task.note}</AppText> : null}
        </View>
      </View>
      <View style={{ gap: 4 }}>
        <Button label={t('checklist.editTask')} variant="ghost" size="md" onPress={onEdit} />
        <Button label={t('checklist.delete')} variant="ghost" size="md" onPress={onDelete} />
      </View>
    </View>
  );
}

function TaskSheet({
  visible, task, busy, onClose, onSubmit,
}: {
  visible: boolean;
  task: ChecklistTask | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: { title: string; dueOn?: string; priority?: Priority; note?: string }) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');

  const key = `${visible}:${task?.id ?? 'new'}`;
  useMemo(() => {
    setTitle(task?.title ?? '');
    setDueOn(task?.dueOn ?? '');
    setNote(task?.note ?? '');
    setPriority(task?.priority ?? 'normal');
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const canSave = title.trim().length > 0 && !busy;

  return (
    <Sheet visible={visible} title={task ? t('checklist.editTask') : t('checklist.addTask')} onClose={onClose}>
      <View style={{ gap: space.md }}>
        <TextField label={t('checklist.taskTitle')} value={title} onChangeText={setTitle} autoFocus />
        <TextField label={t('checklist.dueOn')} value={dueOn} onChangeText={setDueOn} placeholder="2027-03-10" keyboardType="numbers-and-punctuation" />
        <View style={{ gap: space.xs }}>
          <AppText size="sm" color={c.textMuted}>{t('checklist.priority')}</AppText>
          <View style={{ flexDirection: 'row', gap: space.xs }}>
            {PRIORITIES.map((p) => (
              <Button
                key={p}
                label={t(`checklist.priority${p === 'low' ? 'Low' : p === 'high' ? 'High' : 'Normal'}` as 'checklist.priorityLow')}
                size="md"
                variant={priority === p ? 'primary' : 'outline'}
                onPress={() => setPriority(p)}
              />
            ))}
          </View>
        </View>
        <TextField label={t('checklist.note')} value={note} onChangeText={setNote} multiline />
        <Button
          label={t('common.save')}
          disabled={!canSave}
          loading={busy}
          onPress={() => onSubmit({ title: title.trim(), dueOn: asDate(dueOn), priority, note: note.trim() || undefined })}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  progressCard: { backgroundColor: c.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  progressTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  track: { height: 8, borderRadius: 4, backgroundColor: c.selectedBg, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: c.royal },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: c.surface, borderRadius: radius.md, padding: space.md,
  },
  rowDone: { opacity: 0.7 },
  struck: { textDecorationLine: 'line-through' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 3 },
});
