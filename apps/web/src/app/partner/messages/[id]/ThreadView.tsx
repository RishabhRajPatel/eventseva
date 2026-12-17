'use client';

import { useTranslation } from 'react-i18next';
import type { Language } from '@eventseva/core';
import { ChatThread } from '@/components/Chat';
import { vendorSide } from '../MessagesView';

export function ThreadView({ conversationId }: { conversationId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'hi' ? 'hi' : 'en') as Language;
  return <ChatThread side={vendorSide(t, lang)} conversationId={conversationId} title={t('chat.title')} />;
}
