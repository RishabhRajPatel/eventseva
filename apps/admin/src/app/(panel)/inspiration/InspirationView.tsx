'use client';
// The inspiration gallery, from the side that writes it.
//
// Pictures are created as drafts and reach customers only when somebody here publishes them, so the
// publish toggle is the whole point of this page: everything else is description. The API is
// super-admin only and enforces that itself — this page is the menu entry, not the guard.
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/Button';
import { FormField, useFormErrors } from '@/components/FormField';
import { useShell } from '@/components/ShellContext';
import { EmptyState, PageHead, QueryView, StatusPill, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useBusy } from '@/hooks/useBusy';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import type { StatusLabel } from '@/lib/labels';

interface Category {
  id: string;
  key: string;
  name: string;
  itemCount: number;
}

interface Item {
  id: string;
  title: string;
  description: string | null;
  publicId: string;
  width: number;
  height: number;
  tags: string[];
  isPublished: boolean;
  categoryKey: string;
  createdAt: string;
}

interface Draft {
  categoryId: string;
  title: string;
  description: string;
  tags: string;
}

const EMPTY: Draft = { categoryId: '', title: '', description: '', tags: '' };

/** Draft and published, in the panel's own pill vocabulary. */
const PUBLISH_LABELS: Record<string, StatusLabel> = {
  draft: { label: 'Draft', tone: 'warning' },
  published: { label: 'Published', tone: 'success' },
};

const COLS: Col[] = [
  { label: 'Picture' },
  { label: 'Heading' },
  { label: 'Tags' },
  { label: 'State' },
  { label: 'Action' },
];

export function InspirationView() {
  const { toast } = useShell();
  const categories = useApiQuery<{ items: Category[] }>('/v1/inspiration/categories');
  const items = useApiQuery<{ items: Item[]; hasMore: boolean }>('/v1/admin/inspiration');
  const [form, setForm] = useState<Draft>(EMPTY);
  const [file, setFile] = useState<File | null>(null);
  const { setTried, onBlur, show } = useFormErrors();
  const [saving, run] = useBusy();

  const errors: Record<string, string> = {};
  if (!form.title.trim()) errors.title = 'Give the picture a title.';
  if (!form.categoryId) errors.categoryId = 'Pick a heading.';
  if (!file) errors.file = 'Choose an image.';

  const set = (patch: Partial<Draft>) => setForm((f) => ({ ...f, ...patch }));

  /**
   * Sign, upload, register — the same three steps the apps use.
   *
   * The folder is inside the signature, so a signature issued here cannot be redirected into a
   * vendor's media, and there is no endpoint anywhere that takes an unsigned file.
   */
  async function upload(image: File) {
    const signed = await api.post<{ uploadUrl: string; apiKey: string; signature: string; params: Record<string, string> }>(
      '/v1/admin/inspiration/uploads/sign',
    );
    const body = new FormData();
    for (const [k, v] of Object.entries(signed.params)) body.append(k, String(v));
    body.append('api_key', signed.apiKey);
    body.append('signature', signed.signature);
    body.append('file', image);
    const res = await fetch(signed.uploadUrl.startsWith('http') ? signed.uploadUrl : `/api${signed.uploadUrl}`, { method: 'POST', body });
    if (!res.ok) throw new Error('upload failed');
    return (await res.json()) as { public_id: string; width?: number; height?: number };
  }

  /** The browser knows the image's real size; the store does not measure it. */
  const measure = (image: File) =>
    new Promise<{ width: number; height: number }>((resolve) => {
      const url = URL.createObjectURL(image);
      const img = new Image();
      img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight }); URL.revokeObjectURL(url); };
      img.onerror = () => { resolve({ width: 1200, height: 800 }); URL.revokeObjectURL(url); };
      img.src = url;
    });

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setTried(true);
    if (Object.keys(errors).length || !file) return;
    void run(async () => {
      try {
        const size = await measure(file);
        const uploaded = await upload(file);
        await api.post('/v1/admin/inspiration', {
          categoryId: form.categoryId,
          title: form.title.trim(),
          description: form.description.trim() || undefined,
          publicId: uploaded.public_id,
          width: uploaded.width ?? size.width,
          height: uploaded.height ?? size.height,
          tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean),
        });
        setForm(EMPTY);
        setFile(null);
        // Created as a draft on purpose — it reaches customers only once published below.
        toast.success('Added as a draft. Publish it when it is ready.');
        items.reload();
      } catch (err) {
        toast.error(describeError(err));
      }
    });
  }

  function togglePublished(item: Item) {
    void run(async () => {
      try {
        await api.patch(`/v1/admin/inspiration/${item.id}`, { isPublished: !item.isPublished });
        toast.success(item.isPublished ? 'Unpublished. Customers can no longer see it.' : 'Published. Customers can see it now.');
        items.reload();
      } catch (err) {
        toast.error(describeError(err));
      }
    });
  }

  function remove(item: Item) {
    void run(async () => {
      try {
        await api.delete(`/v1/admin/inspiration/${item.id}`);
        toast.success('Deleted.');
        items.reload();
      } catch (err) {
        toast.error(describeError(err));
      }
    });
  }

  return (
    <>
      <PageHead title="Inspiration" subtitle="Pictures customers browse before they search for a vendor." />

      <form id="inspiration-form" className="card stack" onSubmit={save} onBlur={onBlur} noValidate>
        <FormField id="title" label="Title" error={show('title') ? errors.title : undefined}>
          <input id="title" className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={120} />
        </FormField>
        <FormField id="categoryId" label="Heading" error={show('categoryId') ? errors.categoryId : undefined}>
          <select id="categoryId" className="input" value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
            <option value="">—</option>
            {(categories.data?.items ?? []).map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </select>
        </FormField>
        <FormField id="description" label="Description">
          <textarea id="description" className="input" rows={2} value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} />
        </FormField>
        <FormField id="tags" label="Tags (comma separated)">
          <input id="tags" className="input" value={form.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="marigold, lawn" />
        </FormField>
        <FormField id="file" label="Image" error={show('file') ? errors.file : undefined}>
          <input id="file" className="input" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </FormField>
        <Button type="submit" busy={saving} busyLabel="Uploading…">Add as draft</Button>
      </form>

      <QueryView
        state={items}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="No pictures yet">Add one above; it stays a draft until you publish it.</EmptyState>}
        skeleton={<TableSkeleton cols={COLS} />}
      >
        {(data) => (
          <table className="data">
            <TableHead cols={COLS} />
            <tbody>
              {data.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.title}</td>
                  <td>{item.categoryKey}</td>
                  <td>{item.tags.join(', ') || '—'}</td>
                  <td>
                    <StatusPill map={PUBLISH_LABELS} status={item.isPublished ? 'published' : 'draft'} />
                  </td>
                  <td>
                    <Button busy={saving} onClick={() => togglePublished(item)}>
                      {item.isPublished ? 'Unpublish' : 'Publish'}
                    </Button>
                    <Button busy={saving} onClick={() => remove(item)}>Delete</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </QueryView>
    </>
  );
}
