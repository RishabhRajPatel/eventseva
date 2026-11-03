'use client';

// One detail the vendor fills in, drawn from its definition. What is asked for — a car's seats, a
// driver's licence expiry, a hall's capacity — comes from the server (`setup.resourceFields`), so a
// new field added to a category tomorrow appears here with no change to this file.
//
// The customer site has its own version of this (`AnswerField`): same job, different voice. This is
// the Partner app's bundle, where a field is a detail about the vendor's own business rather than a
// question being asked of someone.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { fieldLabel, type FieldDef, type FieldError } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';

interface Props {
  field: FieldDef;
  lang: Language;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: FieldError | null;
}

export function VendorField({ field: f, lang, value, onChange, error }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const label = `${fieldLabel(f, lang)}${f.required ? '' : ` ${t('form.optional')}`}`;
  const message = error === 'required' ? t('form.required') : error === 'invalid' ? t('form.invalid') : null;
  const help = f.help ? (lang === 'hi' ? f.help.hi : f.help.en) : null;
  const errorId = message ? `${id}-error` : undefined;
  const fieldError = message ? (
    <p className="notice notice-error small" id={errorId} role="alert">
      {message}
    </p>
  ) : null;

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

  // boolean, select and multiselect all come down to a set of choices.
  const options =
    f.type === 'boolean'
      ? [
          { value: true as unknown, label: t('common.yes') },
          { value: false as unknown, label: t('common.no') },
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
