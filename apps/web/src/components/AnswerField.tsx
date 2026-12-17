'use client';

// One question, drawn from its definition. Which questions exist, what they are called, what they
// offer and when they are asked all come from the server (the category's template plus the vendor's
// own), so a vendor adding a question tomorrow appears here with no change to this file.
//
// Which of them are shown, and which answers are wrong, is decided by `visibleQuestions` /
// `answerErrors` in @eventseva/app-shared — the same functions the app uses and the same rule the
// server enforces.
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fieldLabel, formatClock, type FieldDef } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { UploadError, uploadAnswerFile } from '@/lib/upload';
import { useUploads } from '@/lib/use-uploads';
import { UploadQueue } from '@/components/UploadQueue';

/** 06:00 to 23:30 every half hour, India time — the same choice the app offers. */
const HALF_HOURS = Array.from({ length: 36 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/** What is wrong with an answer, tied to its field by `aria-describedby`. */
function FieldError({ id, message }: { id: string | undefined; message: string | null }) {
  if (!message) return null;
  return (
    <p className="notice notice-error small" id={id} role="alert">
      {message}
    </p>
  );
}

interface Props {
  field: FieldDef;
  lang: Language;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: 'required' | 'invalid' | null;
}

function FileAnswer({ label, help, value, onChange, message, id }: { label: string; help: string | null; value: unknown; onChange: (v: unknown) => void; message: string | null; id: string }) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<string | null>(null);
  const attached = !!value && typeof value === 'object';

  function pick(file: File | undefined) {
    setProblem(null);
    if (file) uploads.add([file]);
  }

  /** One attachment, but with the same progress and cancel every upload on the site has (UX.md §6). */
  const uploads = useUploads(async (file, opts) => {
    onChange(await uploadAnswerFile(file, opts));
  });

  const reason = (e: unknown) => (e instanceof UploadError && e.code === 'FILE_TOO_BIG' ? t('engineBook.photoTooBig') : e instanceof UploadError && e.code === 'EMPTY_FILE' ? t('web.upload.empty') : t('engineBook.photoFailed'));

  return (
    <div className="stack" style={{ gap: '0.375rem' }}>
      <UploadQueue items={uploads.items} onCancel={uploads.cancel} onRetry={uploads.retry} onDismiss={uploads.dismiss} reason={reason} prefix="web.upload" />
      <label className="field" htmlFor={id}>
        {label}
        {help && <span className="help">{help}</span>}
        <input id={id} type="file" accept="image/*,application/pdf" disabled={uploads.active} onChange={(e) => pick(e.target.files?.[0])} />
      </label>
      {attached && !uploads.active && (
        <p className="small">
          {t('engineBook.photoAttached')}{' '}
          <button type="button" className="chip btn-small" onClick={() => onChange(undefined)}>
            {t('engineBook.photoRemove')}
          </button>
        </p>
      )}
      {(problem ?? message) && (
        <p className="notice notice-error small" role="alert">
          {problem ?? message}
        </p>
      )}
    </div>
  );
}

export function AnswerField({ field: f, lang, value, onChange, error }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const label = fieldLabel(f, lang) + (f.required ? '' : ` ${t('engineBook.optional')}`);
  const message = error === 'required' ? t('engineBook.answerRequired') : error === 'invalid' ? t('engineBook.answerInvalid') : null;
  const help = f.help ? (lang === 'hi' ? f.help.hi : f.help.en) : null;
  const errorId = message ? `${id}-error` : undefined;
  const fieldError = <FieldError id={errorId} message={message} />;

  if (f.type === 'photo') return <FileAnswer label={label} help={help} value={value} onChange={onChange} message={message} id={id} />;

  if (f.type === 'text' || f.type === 'longtext' || f.type === 'number' || f.type === 'date') {
    const common = {
      id,
      value: value === undefined || value === null ? '' : String(value),
      'aria-describedby': errorId,
      'aria-invalid': message ? true : undefined,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value),
    };
    return (
      <div className="stack" style={{ gap: '0.375rem' }}>
        <label className="field" htmlFor={id}>
          {label}
          {help && <span className="help">{help}</span>}
          {f.type === 'longtext' ? (
            <textarea {...common} maxLength={f.maxLength ?? 2000} />
          ) : f.type === 'number' ? (
            <input {...common} type="number" inputMode="numeric" min={f.min} max={f.max} step={1} />
          ) : f.type === 'date' ? (
            <input {...common} type="date" />
          ) : (
            <input {...common} type="text" maxLength={f.maxLength ?? 500} />
          )}
        </label>
        {fieldError}
      </div>
    );
  }

  if (f.type === 'time') {
    return (
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: '0.375rem' }} aria-describedby={errorId}>
        <legend className="field">{label}</legend>
        {help && <span className="help small muted">{help}</span>}
        <div className="chips">
          {HALF_HOURS.map((time) => (
            <button
              key={time}
              type="button"
              className="chip"
              aria-pressed={value === time}
              onClick={() => onChange(value === time && !f.required ? undefined : time)}
            >
              {formatClock(time)}
            </button>
          ))}
        </div>
        {fieldError}
      </fieldset>
    );
  }

  // boolean, select and multiselect all come down to a set of choices.
  const options =
    f.type === 'boolean'
      ? [
          { value: true as unknown, label: t('engineBook.yes') },
          { value: false as unknown, label: t('engineBook.no') },
        ]
      : (f.options ?? []).map((o) => ({ value: o.value as unknown, label: lang === 'hi' ? o.label.hi : o.label.en }));
  const multi = f.type === 'multiselect';
  const isOn = (v: unknown) => (multi ? Array.isArray(value) && value.includes(v) : value === v);
  const toggle = (v: unknown) => {
    if (!multi) return onChange(value === v && !f.required ? undefined : v);
    const list = Array.isArray(value) ? value : [];
    onChange(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  };

  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: '0.375rem' }} aria-describedby={errorId}>
      <legend className="field">{label}</legend>
      {help && <span className="help small muted">{help}</span>}
      <div className="chips">
        {options.map((o) => (
          <button key={String(o.value)} type="button" className="chip" aria-pressed={isOn(o.value)} onClick={() => toggle(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
      {fieldError}
    </fieldset>
  );
}
