'use client';

// Building a service. What the form offers comes from the category, which the server describes in
// `GET /v1/partner/service-setup`: which pricing models are allowed, whether a vehicle or a hall
// has to be chosen, what EventSeva already asks the customer. There is no per-category code here,
// which is the point — an admin adding a category tomorrow gets this form for free.
//
// The form state and its checks are the shared ones (`@eventseva/app-shared`), the same the Partner
// app uses, so the request this page sends is the request that app would send.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  availabilityForm,
  checkPrice,
  paiseToRupeesInput,
  planForms,
  priceRuleForms,
  questionForms,
  toAvailability,
  toPlans,
  toPriceRules,
  toQuestions,
  type AvailabilityForm,
  type EngineService,
  type EnginePricing,
  type EventType,
  type PlanForm,
  type PriceRuleForm,
  type PricingModel,
  type QuestionForm,
  type ServiceSetup,
  type VendorResource,
} from '@eventseva/app-shared';
import { AvailabilitySection, EventTypesSection, PlansSection, PriceRulesSection, QuestionsSection } from '@/components/partner/ServiceConfigSections';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

const TAX_RATES = [0, 5, 12, 18, 28] as const;

interface Form {
  title: string;
  description: string;
  model: PricingModel;
  rate: string;
  taxPercent: number;
  resourceId: string | null;
  cashAllowed: boolean;
  plans: PlanForm[];
  priceRules: PriceRuleForm[];
  questions: QuestionForm[];
  eventTypes: EventType[];
  availability: AvailabilityForm;
}

const blank = (models: PricingModel[]): Form => ({
  title: '',
  description: '',
  model: models[0] ?? 'fixed',
  rate: '',
  taxPercent: 0,
  resourceId: null,
  cashAllowed: false,
  plans: [],
  priceRules: [],
  questions: [],
  eventTypes: [],
  availability: availabilityForm(undefined),
});

const formOf = (s: EngineService): Form => ({
  title: s.title,
  description: s.description ?? '',
  model: s.pricing.model,
  rate: s.pricing.model === 'quote' ? '' : paiseToRupeesInput(s.pricing.ratePaise),
  taxPercent: s.pricing.taxPercent ?? 0,
  resourceId: s.resourceId,
  cashAllowed: s.cashAllowed ?? false,
  plans: planForms(s.plans),
  priceRules: priceRuleForms(s.pricing.adjustments),
  questions: questionForms(s.questions),
  eventTypes: s.eventTypes ?? [],
  availability: availabilityForm(s.rules),
});

export function ServiceEditor({ serviceId }: { serviceId: string | null }) {
  const { t } = useTranslation();
  const router = useRouter();

  const { data: setup } = usePartner<ServiceSetup>('/v1/partner/service-setup');
  const { data: services } = usePartner<{ items: EngineService[] }>(serviceId ? '/v1/partner/engine-services' : null);
  // Cars, halls and artists, when the category books one exclusively.
  // A 'crew' category books the vendor's own team — there is no car or hall to choose.
  const picksResource = !!setup?.resourceKind && setup.resourceKind !== 'crew';
  const { data: resources } = usePartner<{ items: VendorResource[] }>(picksResource ? '/v1/partner/resources' : null);
  // A car vendor lists drivers as well as cars, and this asks for one of them — the car. Removed
  // ones are gone for good and cannot be booked against. Same filter as the Partner app's.
  const choosable = (resources?.items ?? []).filter((r) => r.kind === setup?.resourceKind && r.status !== 'inactive');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existing = serviceId ? services?.items.find((s) => s.id === serviceId) : undefined;
  // Nothing to fill the form with until the category's setup is here, and — when editing — the
  // service itself.
  const ready = setup && (!serviceId || existing);
  const [form, setForm] = useSeededForm<Form>(ready ? (existing?.id ?? 'new') : null, () =>
    existing ? formOf(existing) : blank(setup!.pricingModels),
  );

  if (!setup || !form) {
    return (
      <div className="page">
        <p className="muted">{t('common.loading')}</p>
      </div>
    );
  }

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const locked = !!existing?.disabledReason;

  async function save() {
    if (!form || !setup) return;
    setBusy(true);
    setError(null);
    try {
      // Each `to…` names the first thing wrong, in the words the Partner app uses for it.
      const availability = toAvailability(form.availability);
      if (!availability.ok) throw new Error(t(`serviceConfig.problem.${availability.problem}` as 'serviceConfig.problem.dates'));

      const priceRules = toPriceRules(form.priceRules);
      if (!priceRules.ok) {
        throw new Error(t(`serviceConfig.problem.rule_${priceRules.problem.field}` as 'serviceConfig.problem.rule_label', { n: priceRules.problem.index + 1 }));
      }

      const questions = toQuestions(form.questions, setup.questions.map((q) => q.key));
      if (!questions.ok) {
        throw new Error(
          t(`serviceConfig.problem.question_${questions.problem.field}` as 'serviceConfig.problem.question_label', { n: questions.problem.index + 1 }),
        );
      }

      // The price, which the plans below inherit everything but their own model and rate from.
      const pricing: EnginePricing = { model: form.model, ratePaise: 0, taxPercent: form.taxPercent as EnginePricing['taxPercent'] };
      if (form.model !== 'quote') {
        const price = checkPrice(form.rate);
        if (!price.ok) throw new Error(t(`price.${price.reason}` as 'price.invalid'));
        pricing.ratePaise = price.paise;
      }
      if (priceRules.adjustments.length) pricing.adjustments = priceRules.adjustments;

      // The plans inherit every price field except the model and the rate, which each sets itself.
      const planBase = { ...pricing } as Partial<EnginePricing>;
      delete planBase.model;
      delete planBase.ratePaise;
      const plans = toPlans(form.plans, planBase as Omit<EnginePricing, 'model' | 'ratePaise'>);
      if (!plans.ok) {
        throw new Error(
          plans.problem.field === 'count'
            ? t('serviceConfig.problem.planCount')
            : t(`serviceConfig.problem.plan_${plans.problem.field}` as 'serviceConfig.problem.plan_name', { n: plans.problem.index + 1 }),
        );
      }

      const body = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        pricing,
        rules: availability.rules,
        plans: plans.plans,
        questions: questions.questions,
        eventTypes: form.eventTypes,
        cashAllowed: form.cashAllowed,
        ...(picksResource ? { resourceId: form.resourceId } : {}),
      };

      if (serviceId) await partnerApi.patch(`/v1/partner/engine-services/${serviceId}`, body);
      else await partnerApi.post('/v1/partner/engine-services', body);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e));
      setBusy(false);
    }
  }

  async function remove() {
    if (!serviceId) return;
    setBusy(true);
    setError(null);
    try {
      await partnerApi.delete(`/v1/partner/engine-services/${serviceId}`);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '48rem' }}>
      <div className="spread">
        <h1>{serviceId ? t('engine.editService') : t('engine.newService')}</h1>
        {serviceId && (
          <Link className="chip" href={`/partner/services/${serviceId}/history`}>
            {t('serviceConfig.history')}
          </Link>
        )}
      </div>

      {locked && <p className="notice notice-error">{existing?.disabledReason}</p>}

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <section className="card stack">
          <h2>{t('engine.details')}</h2>
          <label className="field">
            {t('engine.serviceTitle')}
            <input type="text" required maxLength={80} placeholder={t(`engine.titlePlaceholder.${setup.bookingType}` as 'engine.titlePlaceholder.time_window', { defaultValue: '' })} value={form.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label className="field">
            {t('engine.description')}
            <textarea maxLength={1000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </label>

          {picksResource && (
            <label className="field">
              {t(`engine.which.${setup.resourceKind}` as 'engine.which.vehicle')}
              <select value={form.resourceId ?? ''} onChange={(e) => set({ resourceId: e.target.value || null })}>
                <option value="">—</option>
                {choosable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {/* Nothing to choose from is not a mistake either — it is the next thing to do. */}
              {resources && !choosable.length && (
                <span className="help">
                  <Link href="/partner/resources">{t(`engine.addResource.${setup.resourceKind}` as 'engine.addResource.vehicle')}</Link>
                </span>
              )}
            </label>
          )}

          {/* Whether to take cash is the vendor's standing decision about this service, not
              something they settle at the event — so it is set here, as in the Partner app. What
              they actually collected is recorded on the phone, in front of the customer. */}
          <label className="row">
            <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={form.cashAllowed} onChange={(e) => set({ cashAllowed: e.target.checked })} />
            <span>{t('cash.allowLabel')}</span>
          </label>
          <p className="tiny muted">{t('cash.allowHint')}</p>

        </section>

        <section className="card stack">
          <h2>{t('engine.price')}</h2>
          {setup.pricingModels.length > 1 && (
            <label className="field">
              {t('serviceConfig.howPriced')}
              <select value={form.model} onChange={(e) => set({ model: e.target.value as PricingModel })}>
                {setup.pricingModels.map((m) => (
                  <option key={m} value={m}>
                    {t(`engine.model.${m}` as 'engine.model.fixed')}
                  </option>
                ))}
              </select>
            </label>
          )}
          {form.model === 'quote' ? (
            <p className="notice notice-info small">{t('engine.quoteNote')}</p>
          ) : (
            <label className="field">
              {t('serviceConfig.rate')}
              <input type="text" inputMode="decimal" value={form.rate} onChange={(e) => set({ rate: e.target.value })} />
            </label>
          )}
          <label className="field">
            {t('engine.gst')}
            <select value={form.taxPercent} onChange={(e) => set({ taxPercent: Number(e.target.value) })}>
              {TAX_RATES.map((r) => (
                <option key={r} value={r}>
                  {r === 0 ? t('engine.noGst') : `${r}%`}
                </option>
              ))}
            </select>
          </label>
        </section>

        <PlansSection value={form.plans} onChange={(plans) => set({ plans })} models={setup.pricingModels} />
        <PriceRulesSection value={form.priceRules} onChange={(priceRules) => set({ priceRules })} />
        <EventTypesSection value={form.eventTypes} onChange={(eventTypes) => set({ eventTypes })} />
        <AvailabilitySection value={form.availability} onChange={(availability) => set({ availability })} teams={!picksResource} />
        <QuestionsSection
          value={form.questions}
          onChange={(questions) => set({ questions })}
          categoryAsks={setup.questions.map((q) => q.label.en)}
        />

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button className="btn" type="submit" disabled={busy || locked || !form.title.trim()}>
            {busy ? t('common.saving') : t('common.saveChanges')}
          </button>
          <Link className="chip" href="/partner/services">
            {t('common.cancel')}
          </Link>
          {serviceId && !locked && (
            <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void remove()}>
              {t('engine.deleteService')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
