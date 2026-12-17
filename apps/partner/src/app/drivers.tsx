import { useState } from 'react';
import { View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type VendorDriver } from '@eventseva/app-shared';
import { api } from '../lib/api';
import { confirm } from '../lib/confirm';
import { errorText } from '../lib/errors';
import { deliveryKeys, useDrivers } from '../lib/delivery';
import { toast } from '../lib/toast';
import { c, space } from '../lib/theme';
import { useLang } from '../hooks/useLang';
import { Button } from '../components/Button';
import { Card, CardHeader, Row } from '../components/Card';
import { Pill } from '../components/Chip';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { Screen } from '../components/Screen';
import { EmptyInline, QueryView } from '../components/States';
import { Txt } from '../components/Txt';

/**
 * The vendor's drivers, and which of them can open the app.
 *
 * A login is **optional on purpose**: a tent house owner who drives their own lorry, or who writes a
 * driver down only to keep the paperwork straight, never has to make that person an account. Every
 * trip still works with the vendor doing the confirming.
 */
export default function DriversScreen() {
  const { t } = useTranslation();
  const query = useDrivers();

  return (
    <Screen back scroll title={t('drivers.title')} testID="drivers" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <QueryView query={query}>
        {(drivers) =>
          drivers.length ? (
            <View style={{ gap: space.md }}>
              <Notice icon="alert" tone="info">{t('drivers.loginNote')}</Notice>
              {drivers.map((d) => <DriverCard key={d.id} driver={d} />)}
            </View>
          ) : (
            <EmptyInline icon="profile" text={t('drivers.none')} testID="drivers-empty" />
          )
        }
      </QueryView>
    </Screen>
  );
}

function DriverCard({ driver }: { driver: VendorDriver }) {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [opening, setOpening] = useState(false);

  const refresh = () => void qc.invalidateQueries({ queryKey: deliveryKeys.drivers });

  const grant = useMutation({
    mutationFn: () => api.post(`/v1/partner/drivers/${driver.id}/login`, { phone }),
    onSuccess: () => {
      refresh();
      setOpening(false);
      setPhone('');
      toast.success(t('drivers.loginGiven', { name: driver.name }));
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  const revoke = useMutation({
    mutationFn: () => api.delete(`/v1/partner/drivers/${driver.id}/login`),
    onSuccess: () => {
      refresh();
      toast.success(t('drivers.loginRemoved', { name: driver.name }));
    },
    onError: (e) => toast.error(errorText(t, e)),
  });

  return (
    <Card testID={`driver-${driver.id}`}>
      <CardHeader
        title={driver.name}
        right={driver.hasLogin ? <Pill label={t('delivery.hasLogin')} tone="success" testID={`driver-login-${driver.id}`} /> : <Pill label={t('delivery.noLogin')} tone="neutral" />}
      />

      <Row first>
        <Txt size="sm" color={c.textMuted}>{t('drivers.open')}</Txt>
        <Txt size="sm" testID={`driver-open-${driver.id}`}>{driver.openTasks}</Txt>
      </Row>
      <Row>
        <Txt size="sm" color={c.textMuted}>{t('drivers.completed')}</Txt>
        <Txt size="sm">{driver.completed}</Txt>
      </Row>
      {driver.failed ? (
        <Row>
          <Txt size="sm" color={c.textMuted}>{t('drivers.failed')}</Txt>
          <Txt size="sm" color={c.onDanger}>{driver.failed}</Txt>
        </Row>
      ) : null}
      {driver.nextAt ? (
        <Row>
          <Txt size="sm" color={c.textMuted}>{t('drivers.next')}</Txt>
          <Txt size="sm">{formatDateTime(driver.nextAt, lang)}</Txt>
        </Row>
      ) : null}
      {driver.phone ? (
        <Row>
          <Txt size="sm" color={c.textMuted}>{t('drivers.phone')}</Txt>
          <Txt size="sm" testID={`driver-phone-${driver.id}`}>{driver.phone}</Txt>
        </Row>
      ) : null}

      {driver.hasLogin ? (
        <Button
          kind="dangerOutline"
          testID={`driver-revoke-${driver.id}`}
          label={t('drivers.removeLogin')}
          loading={revoke.isPending}
          onPress={() => {
            void confirm({
              title: t('drivers.removeTitle', { name: driver.name }),
              body: t('drivers.removeBody'),
              confirmLabel: t('drivers.removeLogin'),
              cancelLabel: t('common.keep'),
              destructive: true,
            }).then((ok) => ok && revoke.mutate());
          }}
        />
      ) : opening ? (
        <View style={{ gap: space.sm }}>
          <Field
            testID={`driver-phone-input-${driver.id}`}
            label={t('drivers.phone')}
            hint={t('drivers.phoneHint')}
            value={phone}
            onChangeText={(v) => setPhone(v.replace(/\D/g, ''))}
            keyboardType="phone-pad"
            maxLength={10}
            prefix="+91"
          />
          <Button
            testID={`driver-grant-${driver.id}`}
            label={t('drivers.giveLogin')}
            disabled={!/^[6-9]\d{9}$/.test(phone)}
            loading={grant.isPending}
            onPress={() => grant.mutate()}
          />
          <Button kind="ghost" label={t('common.cancel')} onPress={() => setOpening(false)} />
        </View>
      ) : (
        <Button kind="secondary" testID={`driver-open-login-${driver.id}`} label={t('drivers.giveLogin')} onPress={() => setOpening(true)} />
      )}
    </Card>
  );
}
