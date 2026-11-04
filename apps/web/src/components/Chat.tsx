'use client';

// Customer ↔ vendor chat on the website. One component for both sides: the routes are symmetric
// (`/v1/conversations…`) and the server decides which side you are from the token your proxy
// attaches, so the only thing that differs here is which client to call and whose name to show.
//
// Two rules are the server's and are only reflected here:
//
//   • phone numbers and e-mail addresses are masked until a booking between the two is confirmed,
//     so nobody takes the deal outside EventSeva and outside its refund protection. The server
//     masks them; `phoneShared` is what it says about this conversation.
//   • a booking update (`kind: 'booking'`) carries no text — only data. Each side draws its own
//     line from it, which is why the customer and the dashboard pass their own `eventText`.
//
// The apps poll while a chat is open and so does this; there is no socket on the API yet.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type ApiClient, type Conversation, type Message } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';

/** How often an open chat asks for new messages, as in the apps. */
const POLL_MS = 5000;

export interface ChatSide {
  client: Pick<ApiClient, 'get' | 'post'>;
  /** Where a conversation in the list links to. */
  href: (id: string) => string;
  /** The other person's name, which is the vendor for a customer and the customer for a vendor. */
  nameOf: (c: Conversation) => string;
  /** A booking update, in this side's own words. */
  eventText: (m: Pick<Message, 'data'>) => string;
}

export function ConversationList({ side }: { side: ChatSide }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void side.client
      .get<{ items: Conversation[] }>('/v1/conversations')
      .then((r) => live && setItems(r.items))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [side]);

  if (error) {
    return (
      <p className="notice notice-error" role="alert">
        {error}
      </p>
    );
  }
  if (!items) return <p className="muted">{t('common.loading')}</p>;
  if (!items.length) {
    return (
      <div className="card stack">
        <h2>{t('chat.emptyTitle')}</h2>
        <p className="muted small">{t('chat.emptyBody')}</p>
      </div>
    );
  }

  return (
    <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
      {items.map((c) => (
        <li key={c.id}>
          <Link className="card stack spread" style={{ gap: '0.25rem' }} href={side.href(c.id)}>
            <div className="spread">
              <strong>{side.nameOf(c)}</strong>
              {c.unreadCount > 0 && <span className="badge badge-waiting">{c.unreadCount}</span>}
            </div>
            <span className="small muted">
              {c.lastKind === 'booking' ? side.eventText({ data: c.lastData }) : (c.lastMessage ?? t('chat.noMessages'))}
            </span>
            {c.lastMessageAt && <span className="tiny muted">{formatDateTime(c.lastMessageAt)}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ChatThread({ side, conversationId, title }: { side: ChatSide; conversationId: string; title: string }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [phoneShared, setPhoneShared] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const r = await side.client.get<{ items: Message[]; phoneShared: boolean }>(`/v1/conversations/${conversationId}/messages`);
    // The API answers newest first; a conversation reads oldest first.
    setMessages([...r.items].reverse());
    setPhoneShared(r.phoneShared);
  }, [side, conversationId]);

  useEffect(() => {
    let live = true;
    const tick = () => {
      void load().catch((e) => {
        // A poll that fails is not worth a banner; the next one in five seconds may well work.
        if (live && messages === null) setError(errorMessage(e));
      });
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // `messages` is read only to decide whether a first failure is worth showing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages?.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await side.client.post(`/v1/conversations/${conversationId}/messages`, { body });
      setText('');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <h1>{title}</h1>
      {!phoneShared && <p className="notice notice-info small">{t('chat.phoneHint')}</p>}

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {!messages && !error && <p className="muted">{t('common.loading')}</p>}

      {messages && (
        <div className="card stack" style={{ gap: '0.5rem', maxHeight: '28rem', overflowY: 'auto' }} aria-live="polite" aria-label={t('chat.title')}>
          {!messages.length && <p className="muted small">{t('chat.startHint')}</p>}
          {messages.map((m) =>
            m.kind === 'booking' ? (
              <p key={m.id} className="tiny muted" style={{ textAlign: 'center' }}>
                {side.eventText(m)}
              </p>
            ) : (
              <div key={m.id} className="stack" style={{ gap: '0.125rem', alignItems: m.mine ? 'flex-end' : 'flex-start' }}>
                <span className={`bubble${m.mine ? ' bubble-mine' : ''}`} style={{ whiteSpace: 'pre-wrap', textAlign: 'start' }}>
                  {m.body}
                </span>
                <span className="tiny muted">
                  {formatDateTime(m.createdAt)}
                  {m.mine && m.readAt ? ` · ${t('chat.seen')}` : ''}
                </span>
              </div>
            )
          )}
          <div ref={bottom} />
        </div>
      )}

      <form className="row" style={{ gap: '0.5rem' }} onSubmit={(e) => void send(e)}>
        <label className="field" style={{ flex: 1 }}>
          <span className="visually-hidden">{t('chat.messageLabel')}</span>
          <input type="text" maxLength={1000} placeholder={t('chat.placeholder')} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button className="btn" type="submit" disabled={sending || !text.trim()}>
          {sending ? t('chat.sending') : t('chat.send')}
        </button>
      </form>
    </div>
  );
}
