'use client';

// The parts of a service a vendor configures beyond its price: when they take bookings, which
// events it is for, the ways it can be booked, price rules, and their own questions.
//
// The shaping and checking is `@eventseva/app-shared/service-config-form` — the same functions the
// Partner app calls on the same form state, so a service built here and one built on a phone come
// out identical before the server checks either of them. Nothing in this file decides what is
// allowed; it only draws the form and reports the problem the shared code names.
import { useTranslation } from 'react-i18next';
import {
  EVENT_TYPES,
  WEEKDAYS,
  conditionAnswers,
  newPlan,
  newPriceRule,
  newQuestion,
  removeQuestion,
  type AvailabilityForm,
  type EventType,
  type PlanForm,
  type PriceRuleForm,
  type PricingModel,
  type QuestionForm,
} from '@eventseva/app-shared';

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card stack">
      <h2>{title}</h2>
      {hint && <p className="small muted">{hint}</p>}
      {children}
    </section>
  );
}

/** A row of toggles over a fixed set; none selected means "all of them". */
function Toggles<T extends string | number>({
  options,
  selected,
  onChange,
  label,
}: {
  options: readonly T[];
  selected: T[];
  onChange: (next: T[]) => void;
  label: (value: T) => string;
}) {
  const toggle = (v: T) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  return (
    <div className="chips">
      {options.map((o) => (
        <button key={String(o)} type="button" className="chip" aria-pressed={selected.includes(o)} onClick={() => toggle(o)}>
          {label(o)}
        </button>
      ))}
    </div>
  );
}

// ---------- when bookings are taken ----------

export function AvailabilitySection({
  value,
  onChange,
  teams = true,
}: {
  value: AvailabilityForm;
  onChange: (next: AvailabilityForm) => void;
  /** Several bookings at once only means anything for a service done by a team, not one that
      holds a particular car, hall or artist. */
  teams?: boolean;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<AvailabilityForm>) => onChange({ ...value, ...patch });

  return (
    <Section title={t('serviceConfig.availability')}>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field">{t('serviceConfig.workingDays')}</legend>
        <Toggles
          options={WEEKDAYS}
          selected={value.workingDays}
          onChange={(workingDays) => set({ workingDays })}
          label={(d) => DAY_LABELS[WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number])]}
        />
        <span className="help">{t('serviceConfig.workingDaysHint')}</span>
      </fieldset>

      <label className="field">
        {t('serviceConfig.blockedDates')}
        <input type="text" value={value.blockedDates} onChange={(e) => set({ blockedDates: e.target.value })} />
        <span className="help">{t('serviceConfig.blockedDatesHint')}</span>
      </label>

      <div className="row">
        <label className="field grow">
          {t('serviceConfig.maxAdvanceDays')}
          <input type="number" min={1} max={730} value={value.maxAdvanceDays} onChange={(e) => set({ maxAdvanceDays: e.target.value })} />
        </label>
        <label className="field grow">
          {t('serviceConfig.maxPerDay')}
          <input type="number" min={1} max={1000} value={value.maxPerDay} onChange={(e) => set({ maxPerDay: e.target.value })} />
        </label>
      </div>

      <div className="row">
        <label className="field grow">
          {t('serviceConfig.breaks')}
          <input type="text" placeholder="13:00-14:00, 19:00-19:30" value={value.breaks} onChange={(e) => set({ breaks: e.target.value })} />
        </label>
        {teams && (
          <label className="field grow">
            {t('serviceConfig.maxConcurrent')}
            <input type="number" min={1} max={100} value={value.maxConcurrent} onChange={(e) => set({ maxConcurrent: e.target.value })} />
            <span className="help">{t('serviceConfig.maxConcurrentHint')}</span>
          </label>
        )}
      </div>
    </Section>
  );
}

// ---------- which events ----------

export function EventTypesSection({ value, onChange }: { value: EventType[]; onChange: (next: EventType[]) => void }) {
  const { t } = useTranslation();
  return (
    <Section title={t('serviceConfig.eventTypes')} hint={t('serviceConfig.eventTypesHint')}>
      <Toggles options={EVENT_TYPES} selected={value} onChange={onChange} label={(e) => t(`eventType.${e}` as 'eventType.wedding')} />
    </Section>
  );
}

// ---------- ways to book ----------

export function PlansSection({
  value,
  onChange,
  models,
}: {
  value: PlanForm[];
  onChange: (next: PlanForm[]) => void;
  models: PricingModel[];
}) {
  const { t } = useTranslation();
  const at = (i: number, patch: Partial<PlanForm>) => onChange(value.map((p, n) => (n === i ? { ...p, ...patch } : p)));

  return (
    <Section title={t('serviceConfig.plans')} hint={t('serviceConfig.plansHint')}>
      {value.map((plan, i) => (
        <fieldset key={i} className="card-flat stack" style={{ margin: 0 }}>
          <legend className="visually-hidden">{`${t('serviceConfig.plans')} ${i + 1}`}</legend>
          <div className="row">
            <label className="field grow">
              {t('serviceConfig.planName')}
              <input type="text" placeholder={t('serviceConfig.planNamePlaceholder')} value={plan.nameEn} onChange={(e) => at(i, { nameEn: e.target.value })} />
            </label>
            <label className="field grow">
              {t('serviceConfig.inHindi')}
              <input type="text" lang="hi" value={plan.nameHi} onChange={(e) => at(i, { nameHi: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <label className="field grow">
              {t('serviceConfig.howPriced')}
              <select value={plan.model} onChange={(e) => at(i, { model: e.target.value as PricingModel })}>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {t(`engine.model.${m}` as 'engine.model.fixed')}
                  </option>
                ))}
              </select>
            </label>
            {plan.model !== 'quote' && (
              <label className="field grow">
                {t('serviceConfig.rate')}
                <input type="text" inputMode="decimal" value={plan.rate} onChange={(e) => at(i, { rate: e.target.value })} />
              </label>
            )}
          </div>
          <button type="button" className="chip" onClick={() => onChange(value.filter((_, n) => n !== i))}>
            {t('serviceConfig.remove')}
          </button>
        </fieldset>
      ))}
      <button type="button" className="btn btn-secondary btn-small" onClick={() => onChange([...value, newPlan(models[0])])}>
        {value.length ? t('serviceConfig.addPlan') : t('serviceConfig.addPlans')}
      </button>
    </Section>
  );
}

// ---------- price rules ----------

export function PriceRulesSection({ value, onChange }: { value: PriceRuleForm[]; onChange: (next: PriceRuleForm[]) => void }) {
  const { t } = useTranslation();
  const at = (i: number, patch: Partial<PriceRuleForm>) => onChange(value.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  return (
    <Section title={t('serviceConfig.priceRules')} hint={t('serviceConfig.priceRulesHint')}>
      {value.map((rule, i) => (
        <fieldset key={i} className="card-flat stack" style={{ margin: 0 }}>
          <legend className="visually-hidden">{`${t('serviceConfig.priceRules')} ${i + 1}`}</legend>
          <div className="row">
            <label className="field grow">
              {t('serviceConfig.ruleLabel')}
              <input type="text" placeholder={t('serviceConfig.ruleLabelPlaceholder')} value={rule.labelEn} onChange={(e) => at(i, { labelEn: e.target.value })} />
            </label>
            <label className="field grow">
              {t('serviceConfig.inHindi')}
              <input type="text" lang="hi" value={rule.labelHi} onChange={(e) => at(i, { labelHi: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <div className="chips">
              {(['percent', 'amount'] as const).map((kind) => (
                <button key={kind} type="button" className="chip" aria-pressed={rule.kind === kind} onClick={() => at(i, { kind })}>
                  {t(`serviceConfig.${kind}` as 'serviceConfig.percent')}
                </button>
              ))}
            </div>
            <label className="field grow">
              {t(rule.kind === 'percent' ? 'serviceConfig.percentValue' : 'serviceConfig.amountValue')}
              <input type="text" inputMode="decimal" value={rule.value} onChange={(e) => at(i, { value: e.target.value })} />
            </label>
          </div>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('serviceConfig.onDays')}</legend>
            <Toggles
              options={WEEKDAYS}
              selected={rule.days}
              onChange={(days) => at(i, { days })}
              label={(d) => DAY_LABELS[WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number])]}
            />
          </fieldset>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('serviceConfig.forEvents')}</legend>
            <Toggles options={EVENT_TYPES} selected={rule.eventTypes} onChange={(eventTypes) => at(i, { eventTypes })} label={(e) => t(`eventType.${e}` as 'eventType.wedding')} />
          </fieldset>
          <div className="row">
            <label className="field grow">
              {t('serviceConfig.from')}
              <input type="date" value={rule.from} onChange={(e) => at(i, { from: e.target.value })} />
            </label>
            <label className="field grow">
              {t('serviceConfig.until')}
              <input type="date" value={rule.until} onChange={(e) => at(i, { until: e.target.value })} />
            </label>
          </div>
          <button type="button" className="chip" onClick={() => onChange(value.filter((_, n) => n !== i))}>
            {t('serviceConfig.remove')}
          </button>
        </fieldset>
      ))}
      <button type="button" className="btn btn-secondary btn-small" onClick={() => onChange([...value, newPriceRule()])}>
        {t('serviceConfig.addPriceRule')}
      </button>
    </Section>
  );
}

// ---------- the vendor's own questions ----------

const QUESTION_TYPES = ['text', 'longtext', 'number', 'date', 'time', 'boolean', 'select', 'photo'] as const;
const TYPE_LABEL: Record<(typeof QUESTION_TYPES)[number], string> = {
  text: 'serviceConfig.typeText',
  longtext: 'serviceConfig.typeLongText',
  number: 'serviceConfig.typeNumber',
  date: 'serviceConfig.typeDate',
  time: 'serviceConfig.typeTime',
  boolean: 'serviceConfig.typeYesNo',
  select: 'serviceConfig.typeChoice',
  photo: 'serviceConfig.typePhoto',
};

export function QuestionsSection({
  value,
  onChange,
  categoryAsks,
}: {
  value: QuestionForm[];
  onChange: (next: QuestionForm[]) => void;
  categoryAsks: string[];
}) {
  const { t } = useTranslation();
  const at = (i: number, patch: Partial<QuestionForm>) => onChange(value.map((q, n) => (n === i ? { ...q, ...patch } : q)));

  return (
    <Section title={t('serviceConfig.questions')} hint={t('serviceConfig.questionsHint')}>
      {categoryAsks.length > 0 && <p className="tiny muted">{t('serviceConfig.alreadyAsked', { list: categoryAsks.join(', ') })}</p>}

      {value.map((q, i) => {
        // A condition may only point at an earlier question that offers answers to point at.
        const earlier = value.slice(0, i).map((e, n) => ({ index: n, form: e })).filter(({ form }) => conditionAnswers(form).length > 0);
        const chosen = q.showIf ? value[q.showIf.question] : undefined;
        const answers = chosen ? conditionAnswers(chosen) : [];

        return (
          <fieldset key={i} className="card-flat stack" style={{ margin: 0 }}>
            <legend className="visually-hidden">{`${t('serviceConfig.question')} ${i + 1}`}</legend>
            <div className="row">
              <label className="field grow">
                {t('serviceConfig.question')}
                <input type="text" placeholder={t('serviceConfig.questionPlaceholder')} value={q.labelEn} onChange={(e) => at(i, { labelEn: e.target.value })} />
              </label>
              <label className="field grow">
                {t('serviceConfig.inHindi')}
                <input type="text" lang="hi" value={q.labelHi} onChange={(e) => at(i, { labelHi: e.target.value })} />
              </label>
            </div>

            <div className="row">
              <label className="field grow">
                {t('serviceConfig.answerType')}
                <select value={q.type} onChange={(e) => at(i, { type: e.target.value as QuestionForm['type'] })}>
                  {QUESTION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(TYPE_LABEL[type] as 'serviceConfig.typeText')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="row" style={{ alignSelf: 'end', paddingBottom: '0.75rem' }}>
                <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={q.required} onChange={(e) => at(i, { required: e.target.checked })} />
                <span>{t('serviceConfig.required')}</span>
              </label>
            </div>

            {q.type === 'select' && (
              <label className="field">
                {t('serviceConfig.choices')}
                <input type="text" value={q.options} onChange={(e) => at(i, { options: e.target.value })} />
                <span className="help">{t('serviceConfig.choicesHint')}</span>
              </label>
            )}

            {earlier.length > 0 && (
              <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field">{t('serviceConfig.askWhen')}</legend>
                <select
                  value={q.showIf ? String(q.showIf.question) : ''}
                  onChange={(e) => at(i, { showIf: e.target.value === '' ? null : { question: Number(e.target.value), answers: [] } })}
                >
                  <option value="">{t('serviceConfig.always')}</option>
                  {earlier.map(({ index, form }) => (
                    <option key={index} value={index}>
                      {form.labelEn || form.labelHi || `${t('serviceConfig.question')} ${index + 1}`}
                    </option>
                  ))}
                </select>
                {q.showIf && (
                  <Toggles
                    options={answers}
                    selected={q.showIf.answers}
                    onChange={(list) => at(i, { showIf: { question: q.showIf!.question, answers: list } })}
                    label={(a) => (a === 'yes' ? t('common.yes') : a === 'no' ? t('common.no') : a)}
                  />
                )}
              </fieldset>
            )}

            <button type="button" className="chip" onClick={() => onChange(removeQuestion(value, i))}>
              {t('serviceConfig.remove')}
            </button>
          </fieldset>
        );
      })}

      <button type="button" className="btn btn-secondary btn-small" onClick={() => onChange([...value, newQuestion()])}>
        {t('serviceConfig.addQuestion')}
      </button>
    </Section>
  );
}
