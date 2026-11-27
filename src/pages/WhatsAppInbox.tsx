import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot, Check, ChevronRight, Inbox, MessageCircle, Pause, Play, Search, Send, Send as SendIcon, User, X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Input, Select, Skeleton, Tabs, Textarea } from '../components/ui';
import { ErrorState, PageHeader, Avatar } from '../components/bits';
import { fmtDateTime } from '../lib/format';
import { cn } from '../lib/utils';

interface Conversation {
  id: string; customer_name: string | null; customer_number: string; last_message: string | null;
  last_interaction_at: string | null; unread_count: number; status: string; assigned_staff: string | null;
  channel_name: string; channel_ai_enabled: boolean; agent_name: string | null; messages_count: number;
  notes: string | null; created_at: string;
}

interface Message {
  id: string; direction: string; sender: string; body: string | null; media_type: string | null;
  status: string; timestamp: string; sent_by: string | null;
}

const STATUS_META: Record<string, { label: string; tone: 'brand' | 'amber' | 'sky' | 'teal' | 'slate' | 'red' }> = {
  ai_active: { label: 'AI Active', tone: 'brand' },
  waiting_human: { label: 'Waiting for Human', tone: 'amber' },
  assigned_human: { label: 'Assigned to Human', tone: 'sky' },
  resolved: { label: 'Resolved', tone: 'teal' },
  closed: { label: 'Closed', tone: 'slate' },
  failed: { label: 'Failed', tone: 'red' },
};

export default function WhatsAppInbox() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const list = useQuery<{ conversations: Conversation[]; total: number; page: number }>({
    queryKey: ['wa-conversations', activeOrg?.id, status, search, page],
    queryFn: () => api(`/api/whatsapp/conversations?status=${status}&search=${encodeURIComponent(search)}&page=${page}`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
    refetchInterval: 8000,
  });

  const detail = useQuery<{
    conversation: Conversation;
    messages: Message[];
    channel: { id: string; name: string; whatsapp_number: string; ai_enabled: boolean; effective_settings: Record<string, unknown> } | null;
    agent: { id: string; name: string } | null;
  }>({
    queryKey: ['wa-conversation', activeOrg?.id, openId],
    queryFn: () => api(`/api/whatsapp/conversations?id=${openId}`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg && openId),
    refetchInterval: 5000,
  });

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [detail.data?.messages?.length]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['wa-conversations'] });

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!openId) return;
    try {
      const result = await api<{ ok: boolean; error?: string }>('/api/whatsapp/conversations', {
        method: 'POST', orgId: activeOrg?.id, body: { id: openId, action, ...extra },
      });
      if (result.error) push(result.error, 'error');
      else push('تم التنفيذ', 'success');
      queryClient.invalidateQueries({ queryKey: ['wa-conversation'] });
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  const send = async () => {
    if (!draft.trim() || !openId) return;
    setSending(true);
    try {
      const result = await api<{ ok: boolean; error?: string }>('/api/whatsapp/conversations', {
        method: 'POST', orgId: activeOrg?.id, body: { id: openId, action: 'send_message', text: draft.trim() },
      });
      if (result.error) {
        push(`تعذر الإرسال — ${result.error}`, 'error');
      } else {
        push('أُرسلت الرسالة عبر WhatsApp Cloud API — واستلم الموظف المحادثة وتوقف AI', 'success');
        setDraft('');
        queryClient.invalidateQueries({ queryKey: ['wa-conversation'] });
      }
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الإرسال', 'error');
    } finally {
      setSending(false);
    }
  };

  if (list.isError) return <ErrorState message={(list.error as Error).message} onRetry={list.refetch} />;

  const conv = detail.data?.conversation;

  return (
    <div>
      <PageHeader
        title="WhatsApp Inbox"
        description="محادثات عملائك: الوارد والصادر وحالات التسليم والانتقال بين AI والموظف — إرسال حقيقي عبر Cloud API."
        actions={<Badge tone="slate">{list.data ? `${list.data.total} محادثة` : '…'}</Badge>}
      />

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        {/* قائمة المحادثات */}
        <Card className="flex max-h-[74vh] flex-col overflow-hidden">
          <div className="space-y-3 border-b border-line/60 p-3.5">
            <div className="relative">
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="بحث بالاسم أو الرقم…" className="ps-9" />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            </div>
            <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">كل الحالات</option>
              {Object.entries(STATUS_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </div>
          <div className="flex-1 divide-y divide-line/50 overflow-y-auto">
            {list.isLoading ? (
              <div className="space-y-2 p-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
            ) : !list.data || list.data.conversations.length === 0 ? (
              <div className="p-8 text-center">
                <Inbox className="mx-auto h-8 w-8 text-text-secondary" />
                <p className="mt-3 text-[13px] text-text-muted">لا توجد محادثات</p>
                <p className="mt-1 text-[11.5px] leading-5 text-text-secondary">تظهر المحادثات فور وصول أول رسالة عبر الويبهوك</p>
              </div>
            ) : (
              list.data.conversations.map((c) => (
                <button key={c.id} onClick={() => { setOpenId(c.id); act('mark_read').catch(() => {}); }}
                  className={cn('flex w-full items-start gap-3 p-3.5 text-start transition', openId === c.id ? 'bg-brand-500/[0.07]' : 'hover:bg-secondary/40')}>
                  <Avatar name={c.customer_name || c.customer_number} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-[13.5px] font-semibold text-text-main">{c.customer_name || c.customer_number}</p>
                      {c.unread_count > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-500 px-1.5 text-[10px] font-bold text-ink-950">{c.unread_count}</span>}
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-text-secondary">{c.last_message || '—'}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone={STATUS_META[c.status]?.tone || 'slate'}>{STATUS_META[c.status]?.label || c.status}</Badge>
                      <span className="text-[10px] text-text-secondary">{c.channel_name}</span>
                      <span className="text-[10px] text-text-secondary">· {fmtDateTime(c.last_interaction_at)}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </Card>

        {/* المحادثة المفتوحة */}
        <Card className="flex max-h-[74vh] flex-col overflow-hidden">
          {!openId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
              <MessageCircle className="h-10 w-10 text-text-secondary" />
              <p className="text-[14px] text-text-muted">اختر محادثة لعرضها</p>
              <p className="max-w-sm text-[12px] leading-6 text-text-secondary">تعرض الرسائل الواردة والصادرة وحالات التسليم والقراءة وسجل انتقال المحادثة بين AI والموظف.</p>
            </div>
          ) : detail.isLoading || !detail.data ? (
            <div className="space-y-3 p-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 border-b border-line/60 px-4 py-3">
                <Avatar name={conv?.customer_name || conv?.customer_number} size={38} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-semibold text-text-main">{conv?.customer_name || conv?.customer_number}</p>
                  <p className="font-mono text-[11px] text-text-secondary" dir="ltr">+{conv?.customer_number}</p>
                </div>
                <Badge tone={STATUS_META[conv?.status || '']?.tone || 'slate'}>{STATUS_META[conv?.status || '']?.label || conv?.status}</Badge>
                {detail.data.channel && <Badge tone={detail.data.channel.ai_enabled ? 'brand' : 'amber'}>{detail.data.channel.ai_enabled ? 'AI في القناة يعمل' : 'AI في القناة موقوف'}</Badge>}
                {conv?.assigned_staff && <Badge tone="sky"><User className="h-3 w-3" />{conv.assigned_staff}</Badge>}
                <div className="flex items-center gap-1">
                  {conv?.status === 'ai_active' ? (
                    <Button variant="outline" size="sm" icon={<Pause className="h-3.5 w-3.5" />} onClick={() => act('pause_ai')}>إيقاف AI واستلامها</Button>
                  ) : (
                    <Button variant="outline" size="sm" icon={<Play className="h-3.5 w-3.5" />} onClick={() => act('resume_ai')}>إعادة AI</Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => act('set_status', { status: 'resolved' })}>حلّت</Button>
                  <Button variant="ghost" size="sm" onClick={() => act('set_status', { status: 'closed' })}>إغلاق</Button>
                </div>
              </div>

              <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
                {detail.data.messages.length === 0 && <p className="py-8 text-center text-[12.5px] text-text-secondary">لا رسائل بعد</p>}
                {detail.data.messages.map((m) => (
                  <div key={m.id} className={cn('flex gap-2.5', m.direction === 'out' ? 'justify-start' : 'justify-end')}>
                    {m.direction === 'out' && (
                      <div className={cn('mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', m.sender === 'ai' ? 'bg-brand-500/15 text-brand-300' : 'bg-sky-500/15 text-sky-300')}>
                        {m.sender === 'ai' ? <Bot className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
                      </div>
                    )}
                    <div className="max-w-[70%]">
                      <div className={cn(
                        'rounded-2xl border px-3.5 py-2.5 text-[13px] leading-6',
                        m.direction === 'out' ? 'border-brand-500/20 bg-brand-500/[0.06] text-text-main' : 'border-line bg-ink-800/80 text-text-main'
                      )}>
                        {m.body}
                        {m.media_type && m.media_type !== 'text' && (
                          <p className="mt-1 text-[10.5px] text-text-secondary">مرفق: {m.media_type === 'image' ? 'صورة' : m.media_type === 'document' ? 'ملف' : m.media_type}</p>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[10px] text-text-secondary">
                        <span>{fmtDateTime(m.timestamp)}</span>
                        <span>·</span>
                        <span>{m.sender === 'ai' ? 'AI' : m.sender === 'human' ? (m.sent_by || 'موظف') : 'العميل'}</span>
                        {m.direction === 'out' && (
                          <span className={cn(
                            'inline-flex items-center gap-0.5',
                            m.status === 'read' ? 'text-brand-400' : m.status === 'failed' ? 'text-red-400' : 'text-text-secondary'
                          )}>
                            {m.status === 'read' ? <><Check className="h-3 w-3" /><Check className="-ms-2 h-3 w-3" /></> : m.status === 'failed' ? 'فشل' : m.status === 'delivered' ? <Check className="h-3 w-3" /> : <Send className="h-3 w-3" />}
                          </span>
                        )}
                      </div>
                    </div>
                    {m.direction === 'in' && <Avatar name={conv?.customer_name || ''} size={28} />}
                  </div>
                ))}
              </div>

              <div className="space-y-2.5 border-t border-line/60 p-3.5">
                <div className="flex items-end gap-2">
                  <Textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={conv?.status === 'ai_active' ? 'اكتب رداً كموظف — سيستلم الموظف المحادثة ويتوقف AI…' : 'رد الموظف…'}
                    className="min-h-[42px] flex-1"
                    rows={1}
                  />
                  <Button loading={sending} disabled={!draft.trim()} onClick={send} icon={<SendIcon className="h-4 w-4 -scale-x-100" />}>إرسال</Button>
                </div>
                <div className="flex items-center gap-2">
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة داخلية (لا تُرسل للعميل)…" className="h-9" />
                  <Button variant="ghost" size="sm" disabled={!note.trim()} onClick={async () => { await act('add_note', { note }); setNote(''); }}>حفظ الملاحظة</Button>
                </div>
                {conv?.notes && (
                  <details className="rounded-xl border border-line/60 bg-secondary/40 p-3">
                    <summary className="cursor-pointer text-[11.5px] font-medium text-text-muted">سجل الملاحظات الداخلية</summary>
                    <pre className="mt-2 whitespace-pre-wrap text-[11px] leading-6 text-text-secondary">{conv.notes}</pre>
                  </details>
                )}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
