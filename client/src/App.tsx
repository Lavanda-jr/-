import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { getRussianHoliday } from './holidays';

const tg = (window as any).Telegram?.WebApp;
type HW = { id: number; subject_id: number; subject_name: string; due_date: string; description: string; teacher?: string | null; link?: string | null; author: string; created_by: string; is_private?: boolean; progress_status?: Exclude<ProgressStatus, 'not_started'> | null };
type Attachment = { id: number; homework_id: number; name: string; mime_type: string; size_bytes: number; uploaded_by: string | null; created_at: string; uploader?: string };
type Subject = { id: number; name: string; source?: 'manual' | 'schedule'; created_by?: string | number };
type ProgressStatus = 'not_started' | 'in_progress' | 'done';
const PROGRESS_LABEL: Record<ProgressStatus, string> = {
  not_started: 'Не начинал',
  in_progress: 'В процессе',
  done: 'Выполнено',
};
type User = { id: string; first_name: string; last_name?: string; username?: string; display_name?: string | null; role: 'admin' | 'user'; is_active: boolean };
type Tab = 'assignments' | 'cal' | 'notifications' | 'me';

let gid = 0;
async function api<T = any>(path: string, opt: RequestInit = {}): Promise<T> {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json', Authorization: 'tma ' + (tg?.initData ?? ''), 'X-Group': String(gid) } });
  if (r.status === 204) return undefined as T;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Ошибка запроса');
  return j;
}

async function attachmentApi<T = any>(path: string, opt: RequestInit = {}): Promise<T> {
  const r = await fetch('/api' + path, {
    ...opt,
    headers: {
      Authorization: 'tma ' + (tg?.initData ?? ''),
      'X-Group': String(gid),
      ...(opt.headers || {})
    }
  });
  if (r.status === 204) return undefined as T;
  const type = r.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await r.json().catch(() => ({})) : await r.blob();
  if (!r.ok) throw new Error((payload as any)?.error || 'Не удалось обработать файл');
  return payload as T;
}
const fileSizeLabel = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.max(1, Math.round(bytes / 1024))} КБ`
  : `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const label = (s: string) => {
  const diff = Math.round((+new Date(s + 'T00:00') - +new Date(iso(new Date()) + 'T00:00')) / 864e5);
  if (diff === 0) return 'Сегодня'; if (diff === 1) return 'Завтра'; if (diff === -1) return 'Вчера';
  return new Date(s + 'T00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
};
const haptic = (t: 'success' | 'error') => tg?.HapticFeedback?.notificationOccurred(t);
const SUBJECT_LABELS: Record<string, string> = {
  'Теоретическая экономика и история экономической науки': 'Теор. экон.',
  'Информационные технологии в экономике': 'Инф. техн.',
  'Основы российской государственности': 'ОРГ',
  'Безопасность жизнедеятельности': 'БЖД',
  'Физическая культура и спорт': 'Физ-ра',
  'Финансовая математика': 'Фин. матем.',
  'Иностранный язык': 'Иностр. язык',
  'История России': 'История',
  'Математический анализ': 'Мат. анализ',
  'Линейная алгебра и аналитическая геометрия': 'Лин. алгебра',
  'Линейная алгебра': 'Лин. алгебра',
  'Дискретная математика': 'Дискр. матем.',
  'Теория вероятностей и математическая статистика': 'Теор. вероятн.',
  'Экономическая теория': 'Экон. теория',
  'Микроэкономика': 'Микроэкон.',
  'Макроэкономика': 'Макроэкон.',
  'История экономических учений': 'Ист. экон. учений',
  'Философия': 'Философия',
  'Правоведение': 'Право',
  'Физика': 'Физика',
  'Химия': 'Химия',
};
const subjectLabel = (name: string) => SUBJECT_LABELS[name] ?? name;

function List({ items, subjects, onOpen }: { items: HW[]; subjects: Subject[]; onOpen: (h: HW) => void }) {
  if (!items.length) return <p className="py-16 text-center text-muted">Заданий нет</p>;
  const groups = items.reduce((m, h) => m.set(h.due_date, [...(m.get(h.due_date) ?? []), h]), new Map<string, HW[]>());
  return <div className="fade space-y-6">{[...groups].map(([d, hs]) => (
    <section key={d}>
      <h3 className="mb-2 px-1 text-xs font-medium uppercase tracking-wider text-muted">{label(d)}</h3>
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
        {hs.map(h => (
          <button key={h.id} onClick={() => onOpen(h)} className={`task-row block w-full px-4 py-3 text-left active:bg-line/60 ${h.is_private ? 'bg-muted/5' : ''}`}>
            <div className="flex flex-wrap items-center gap-2"><span className={`rounded-md px-2 py-0.5 text-xs font-medium ${h.is_private ? 'bg-muted/15 text-muted' : 'bg-accent/10 text-accent'}`}>{subjectLabel(subjects.find(s => s.id === h.subject_id)?.name ?? h.subject_name)}</span>{h.is_private && <span className="rounded-md bg-muted/15 px-2 py-0.5 text-[11px] font-medium text-muted">Личное</span>}</div>
            <div className="mt-0.5 line-clamp-2 text-[15px] leading-snug">{h.description}</div>
            {h.progress_status && <div className={`mt-2 text-xs font-medium ${h.progress_status === 'done' ? 'text-emerald-600' : 'text-amber-600'}`}>{PROGRESS_LABEL[h.progress_status]}</div>}
          </button>))}
      </div>
    </section>))}</div>;
}

const primaryActionClass = 'shrink-0 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-accent/30 active:scale-95';

function All({ subjects, groupId, onOpen, onCreate, rev }: { subjects: Subject[]; groupId: number; onOpen: (h: HW) => void; onCreate: () => void; rev: number }) {
  const [q, setQ] = useState(''), [sub, setSub] = useState(0), [from, setFrom] = useState('');
  const [progress, setProgress] = useState<'all' | 'not_started' | 'in_progress' | 'done'>('all');
  const [hideDone, setHideDone] = useState(false), [items, setItems] = useState<HW[]>([]), [loadError, setLoadError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => { setSub(0); setProgress('all'); setHideDone(false); }, [groupId]);
  useEffect(() => {
    let active = true;
    setLoading(true); setLoadError('');
    const p = new URLSearchParams(); if (q) p.set('q', q); if (sub) p.set('subject', String(sub)); if (from) p.set('from', from);
    if (progress !== 'all') p.set('progress', progress);
    if (hideDone) p.set('hide_done', '1');
    const t = setTimeout(() => api<HW[]>('/homework?' + p)
      .then(result => { if (active) setItems(result); })
      .catch((error: Error) => { if (active) setLoadError(error.message || 'Не удалось загрузить задания'); })
      .finally(() => { if (active) setLoading(false); }), 250);
    return () => { active = false; clearTimeout(t); };
  }, [q, sub, from, progress, hideDone, rev, groupId]);
  return <div>
    <div className="mb-4 flex items-center justify-between gap-3"><h1 className="text-3xl font-semibold tracking-tight">Все задания</h1><button onClick={onCreate} className={primaryActionClass}>＋ Задание</button></div>
    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Поиск по заданиям и предметам" className="mb-3 w-full rounded-xl border border-line bg-card px-4 py-2.5 outline-none focus:border-accent" />
    <details className="mb-5 rounded-xl border border-line bg-card px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium">
        <span>Фильтры{(sub || progress !== 'all' || hideDone || from) ? ` · ${Number(Boolean(sub)) + Number(progress !== 'all') + Number(hideDone) + Number(Boolean(from))}` : ''}</span>
        <span className="text-muted">⌄</span>
      </summary>
      <div className="mt-3 space-y-3 border-t border-line pt-3">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="assignments-subject-filter" className="text-sm text-muted">Предмет</label>
          <select id="assignments-subject-filter" value={sub} onChange={e => setSub(Number(e.target.value))} className="max-w-[70%] rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg">
            <option value={0}>Все предметы</option>
            {subjects.map(s => <option key={s.id} value={s.id}>{subjectLabel(s.name)}</option>)}
          </select>
        </div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="assignments-progress-filter" className="text-sm text-muted">Статус</label>
          <select id="assignments-progress-filter" value={progress} onChange={e => setProgress(e.target.value as typeof progress)} className="max-w-[70%] rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg">
            <option value="all">Все задания</option><option value="not_started">Не начинал</option><option value="in_progress">В процессе</option><option value="done">Выполнено</option>
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={hideDone} onChange={e => setHideDone(e.target.checked)} className="h-4 w-4 accent-[var(--color-accent)]" />
          Скрывать выполненные
        </label>
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
          <label className="flex items-center gap-2">Срок от <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="rounded-lg border border-line bg-bg px-2 py-1 text-fg" /></label>
          {(sub || progress !== 'all' || hideDone || from) && <button type="button" onClick={() => { setSub(0); setProgress('all'); setHideDone(false); setFrom(''); }} className="text-accent">Сбросить фильтры</button>}
        </div>
      </div>
    </details>
    {loadError && <p role="alert" className="mb-3 rounded-xl border border-red-500/20 bg-red-500/5 px-3 py-2 text-sm text-red-500">Не удалось загрузить задания: {loadError}</p>}
    {loading ? <div className="space-y-3 py-2" aria-label="Загрузка заданий"><div className="h-4 w-24 animate-pulse rounded bg-line" /><div className="h-24 rounded-2xl bg-card" /><div className="h-24 rounded-2xl bg-card" /></div>
      : loadError ? null
      : items.length ? <List items={items} subjects={subjects} onOpen={onOpen} />
      : <p className="py-16 text-center text-muted">{q || sub || progress !== 'all' || hideDone || from ? 'По заданным условиям ничего не найдено' : 'Заданий пока нет'}</p>}
  </div>;
}

const field = 'w-full rounded-xl border border-line bg-card px-4 py-3 outline-none focus:border-accent';
function Form({ subjects, initial, defaultDate, presetSubject, onDone }: { subjects: Subject[]; initial?: HW; defaultDate?: string; presetSubject?: string; onDone: (h: HW) => void }) {
  const presetId = presetSubject ? subjects.find(x => x.name.toLowerCase() === presetSubject.toLowerCase())?.id : undefined;
  const [sid, setSid] = useState<string>(initial ? String(initial.subject_id) : presetId ? String(presetId) : presetSubject ? '__new' : '');
  const [availableSubjects, setAvailableSubjects] = useState<Subject[]>(subjects);
  const [newName, setNewName] = useState(!initial && presetSubject && !presetId ? presetSubject : ''), [date, setDate] = useState(initial?.due_date ?? defaultDate ?? addDays(1));
  const [desc, setDesc] = useState(initial?.description ?? '')
  const [link, setLink] = useState(initial?.link ?? ''), [isPrivate, setIsPrivate] = useState(Boolean(initial?.is_private)), [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  useEffect(() => { setAvailableSubjects(subjects); }, [subjects]);
  useEffect(() => {
    let active = true;
    api<Subject[]>('/subjects').then(result => { if (active) setAvailableSubjects(result); }).catch(() => {});
    return () => { active = false; };
  }, []);

  const submit = async () => {
    if (busy) return;
    const isNew = sid === '__new';
    if (!sid || (isNew && !newName.trim())) return setErr('Выберите предмет');
    if (!desc.trim()) return setErr('Опишите задание');
    if (link && !/^https?:\/\//i.test(link)) return setErr('Ссылка должна начинаться с http(s)://');
    setBusy(true); setErr(''); tg?.MainButton.showProgress?.();
    try {
      const body = JSON.stringify({ ...(isNew ? { subject_name: newName.trim() } : { subject_id: Number(sid) }), due_date: date, description: desc, link: link || '', is_private: isPrivate });
      const hw = await api<HW>(initial ? `/homework/${initial.id}` : '/homework', { method: initial ? 'PUT' : 'POST', body });
      haptic('success'); onDone(hw);
    } catch (e: any) { setErr(e.message); haptic('error'); } finally { setBusy(false); tg?.MainButton.hideProgress?.(); }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    if (!tg?.MainButton) return;
    const handler = () => submitRef.current();
    tg.MainButton.setText(initial ? 'Сохранить' : 'Добавить задание');
    tg.MainButton.onClick(handler);
    tg.MainButton.show();
    return () => { tg.MainButton.offClick(handler); tg.MainButton.hide(); };
  }, [initial?.id]);
  const paste = () => tg?.readTextFromClipboard?.((t: string | null) => t && setDesc(t));

  return <div className="fade space-y-3">
    <h1 className="mb-4 text-3xl font-semibold tracking-tight">{initial ? 'Редактирование' : 'Новое задание'}</h1>
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {availableSubjects.map(s => <button type="button" key={s.id} onClick={() => { setSid(String(s.id)); setNewName(''); }} className={`rounded-full border px-3.5 py-2 text-sm ${sid === String(s.id) ? 'border-accent bg-accent text-white' : 'border-line bg-card active:bg-line/60'}`}>{subjectLabel(s.name)}</button>)}
        <button type="button" onClick={() => { setSid('__new'); setNewName(''); }} className={`rounded-full border px-3.5 py-2 text-sm ${sid === '__new' ? 'border-accent bg-accent text-white' : 'border-dashed border-accent text-accent'}`}>＋ Новый</button>
      </div>
      {!availableSubjects.length && <p className="text-sm text-muted">Предметов пока нет, создайте первый.</p>}
      {sid === '__new' && <input autoFocus value={newName} onChange={e => setNewName(e.target.value)} placeholder="Название нового предмета" maxLength={80} className={field} />}
    </section>
    <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} />
    <label className="flex items-start gap-3 rounded-xl border border-line bg-card px-4 py-3">
      <input type="checkbox" checked={isPrivate} onChange={e => setIsPrivate(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--color-accent)]" />
      <span className="min-w-0"><span className="block text-sm font-medium">Личное задание</span><span className="mt-0.5 block text-xs text-muted">Видно только тебе. Не появится у группы и не отправит уведомления.</span></span>
    </label>
    <div className="relative"><textarea value={desc} onChange={e => setDesc(e.target.value)} rows={6} maxLength={4000} placeholder="Что задали?" className={field + ' resize-none'} />
      <button type="button" onClick={paste} className="absolute bottom-3 right-3 text-sm text-accent">Вставить</button></div>
    <input value={link} onChange={e => setLink(e.target.value)} placeholder="Ссылка на материалы (необязательно)" inputMode="url" className={field} />
    {err && <p className="px-1 text-sm text-red-500">{err}</p>}
  </div>;
}

function Detail({ h, me, role, onEdit, onDeleted }: { h: HW; me: User; role: Role; onEdit: () => void; onDeleted: () => void }) {
  const [progress, setProgress] = useState<ProgressStatus>('not_started');
  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(true);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const [attachmentsError, setAttachmentsError] = useState('');
  const [preview, setPreview] = useState<{ name: string; mime: string; url: string } | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    api<{ status: ProgressStatus }>(`/homework/${h.id}/progress`)
      .then(r => { if (active) setProgress(r.status); })
      .catch(e => { if (active) setProgressError(e.message); });
    return () => { active = false; };
  }, [h.id]);
  const loadAttachments = useCallback(async () => {
    setAttachmentsLoading(true);
    try {
      const result = await attachmentApi<Attachment[]>(`/homework/${h.id}/attachments`);
      setAttachments(result);
      setAttachmentsError('');
    } catch (e: any) { setAttachmentsError(e.message || 'Не удалось загрузить список файлов'); }
    finally { setAttachmentsLoading(false); }
  }, [h.id]);
  useEffect(() => { loadAttachments(); }, [loadAttachments]);
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview?.url]);

  const changeProgress = async (status: ProgressStatus) => {
    setProgressBusy(true); setProgressError('');
    try {
      const result = await api<{ status: ProgressStatus }>(`/homework/${h.id}/progress`, {
        method: 'PUT', body: JSON.stringify({ status })
      });
      setProgress(result.status); haptic('success');
    } catch (e: any) {
      setProgressError(e.message); haptic('error');
    } finally { setProgressBusy(false); }
  };
  const isOwner = String(h.created_by) === String(me.id);
  const can = h.is_private ? isOwner : role !== 'member' || isOwner;
  const canManageAttachments = role === 'admin' || role === 'editor';
  const del = () => tg?.showConfirm('Удалить задание?', async (ok: boolean) => { if (ok) { await api(`/homework/${h.id}`, { method: 'DELETE' }); onDeleted(); } });
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setAttachmentsBusy(true); setAttachmentsError('');
    try {
      for (const file of Array.from(files)) {
        await attachmentApi<Attachment>(`/homework/${h.id}/attachments`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
            'X-File-Mime': file.type || 'application/octet-stream'
          },
          body: file
        });
      }
      await loadAttachments();
      haptic('success');
    } catch (e: any) {
      setAttachmentsError(e.message || 'Не удалось загрузить файл');
      haptic('error');
      await loadAttachments();
    } finally {
      setAttachmentsBusy(false);
      if (uploadInput.current) uploadInput.current.value = '';
    }
  };
  const openAttachment = async (file: Attachment) => {
    try {
      const blob = await attachmentApi<Blob>(`/homework/${h.id}/attachments/${file.id}`);
      const url = URL.createObjectURL(blob);
      if (file.mime_type === 'application/pdf' || file.mime_type.startsWith('image/')) {
        setPreview({ name: file.name, mime: file.mime_type, url });
      } else {
        const a = document.createElement('a');
        a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (e: any) { setAttachmentsError(e.message || 'Не удалось открыть файл'); }
  };
  const savePreview = async () => {
    if (!preview) return;
    try {
      const response = await fetch(preview.url);
      const blob = await response.blob();
      const file = new File([blob], preview.name, { type: preview.mime });
      const nav = navigator as any;
      if (nav.share && nav.canShare?.({ files: [file] })) {
        await nav.share({ files: [file], title: preview.name });
      } else {
        const a = document.createElement('a');
        a.href = preview.url;
        a.download = preview.name;
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setAttachmentsError('Не удалось сохранить файл. Попробуй открыть его отдельно и сохранить через меню браузера.');
    }
  };
  const removeAttachment = async (file: Attachment) => {
    const remove = async (ok: boolean) => {
      if (!ok) return;
      setAttachmentsBusy(true); setAttachmentsError('');
      try {
        await attachmentApi(`/homework/${h.id}/attachments/${file.id}`, { method: 'DELETE' });
        setAttachments(prev => prev.filter(x => x.id !== file.id));
        haptic('success');
      } catch (e: any) { setAttachmentsError(e.message || 'Не удалось удалить файл'); }
      finally { setAttachmentsBusy(false); }
    };
    if (tg?.showConfirm) tg.showConfirm(`Удалить «${file.name}»?`, remove);
    else remove(window.confirm(`Удалить «${file.name}»?`));
  };
  return <div className="fade">
    <div className="flex items-center gap-2 text-sm font-medium"><span className={h.is_private ? 'text-muted' : 'text-accent'}>{subjectLabel(h.subject_name)}</span>{h.is_private && <span className="rounded-md bg-muted/15 px-2 py-0.5 text-xs font-medium text-muted">Личное</span>}</div>
    <h1 className="mt-1 text-2xl font-semibold tracking-tight">{label(h.due_date)}</h1>
    <p className="mt-5 whitespace-pre-wrap text-[17px] leading-relaxed">{h.description}</p>
    {h.link && <button onClick={() => tg?.openLink(h.link)} className="mt-3 block text-accent">Материалы ↗</button>}

    <section className="mt-7 rounded-2xl border border-line bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">Прикреплённые файлы</h2>
          <p className="mt-0.5 text-xs text-muted">{attachments.length ? `${attachments.length} файл(ов)` : 'Материалы к этому заданию'}</p>
        </div>
        {canManageAttachments && <button type="button" disabled={attachmentsBusy} onClick={() => uploadInput.current?.click()} className="shrink-0 rounded-xl bg-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
          {attachmentsBusy ? 'Загрузка…' : '＋ Добавить'}
        </button>}
        <input ref={uploadInput} type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.jpg,.jpeg,.png,.webp,.zip" className="hidden" onChange={e => upload(e.target.files)} />
      </div>
      <p className="mb-3 text-xs text-muted">PDF, Word, Excel, PowerPoint, TXT, CSV, изображения и ZIP · до 10 МБ на файл</p>
      {attachmentsError && <p role="alert" className="mb-3 rounded-lg bg-red-500/5 px-3 py-2 text-sm text-red-500">{attachmentsError}</p>}
      {attachmentsLoading ? <p className="py-3 text-sm text-muted">Загрузка файлов…</p>
        : !attachments.length ? <p className="rounded-xl border border-dashed border-line px-3 py-5 text-center text-sm text-muted">Пока нет прикреплённых файлов</p>
        : <div className="divide-y divide-line">
          {attachments.map(file => <div key={file.id} className="flex items-center gap-3 py-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
              <Ico>{file.mime_type === 'application/pdf' ? <><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M9 15h6M9 18h4"/></> : file.mime_type.startsWith('image/') ? <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 15-5-5L5 20"/></> : <><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M9 14h6M9 17h6"/></>}</Ico>
            </div>
            <button type="button" onClick={() => openAttachment(file)} className="min-w-0 flex-1 text-left">
              <span className="block truncate text-sm font-medium">{file.name}</span>
              <span className="mt-0.5 block text-xs text-muted">{fileSizeLabel(Number(file.size_bytes))}{file.uploader ? ` · ${file.uploader}` : ''}</span>
            </button>
            {canManageAttachments && <button type="button" disabled={attachmentsBusy} aria-label="Удалить файл" onClick={() => removeAttachment(file)} className="rounded-lg p-2 text-muted disabled:opacity-40"><Ico><path d="M4 7h16M10 11v6M14 11v6M5 7l1 14h12l1-14M9 7V4h6v3"/></Ico></button>}
          </div>)}
        </div>}
    </section>

    <div className="mt-7 rounded-2xl border border-line bg-card p-4">
      <div className="mb-2 text-sm font-medium">Мой прогресс</div>
      <select value={progress} disabled={progressBusy} onChange={e => changeProgress(e.target.value as ProgressStatus)}
        className="w-full rounded-xl border border-line bg-bg px-3 py-3">
        <option value="not_started">Не начинал</option>
        <option value="in_progress">В процессе</option>
        <option value="done">Выполнено</option>
      </select>
      {progressError && <p className="mt-2 text-sm text-red-500">{progressError}</p>}
    </div>
    <p className="mt-6 text-xs text-muted">Добавил(а): {h.author}</p>
    {can && <div className="mt-8 flex gap-3">
      <button onClick={onEdit} className="flex-1 rounded-xl border border-line bg-card py-3">Изменить</button>
      <button onClick={del} className="flex-1 rounded-xl border border-line bg-card py-3 text-red-500">Удалить</button></div>}
    {preview && <div className="fixed inset-0 z-[100] flex flex-col bg-black/90 p-3" role="dialog" aria-modal="true" aria-label={preview.name}>
      <div className="flex items-center justify-between gap-2 pb-3 text-white">
        <span className="min-w-0 truncate text-sm font-medium">{preview.name}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => window.open(preview.url, '_blank', 'noopener,noreferrer')} className="rounded-lg bg-white/15 px-3 py-2 text-sm">Открыть</button>
          <button type="button" onClick={savePreview} className="rounded-lg bg-white/15 px-3 py-2 text-sm">Сохранить</button>
          <button type="button" onClick={() => setPreview(null)} className="rounded-lg bg-white/15 px-3 py-2 text-sm">Закрыть</button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-xl bg-white">
        {preview.mime === 'application/pdf'
          ? <iframe title={preview.name} src={preview.url} className="h-full min-h-[70vh] w-full border-0" />
          : <img src={preview.url} alt={preview.name} className="mx-auto max-h-full max-w-full object-contain" />}
      </div>
    </div>}
  </div>;
}

type Role = 'admin' | 'editor' | 'member';
type Group = { id: number; name: string; role: Role };
type ScheduleInstitute = { name: string; groups: string[]; source?: string; status?: 'pending' | 'ready' | 'error'; error?: string | null; synced_at?: string | null };
type ScheduleState = { schedule_institute?: string | null; schedule_group?: string | null; schedule_synced_at?: string | null; lessons: { id: number; weekday: string; time_label: string; subject: string; teacher: string; room: string; week_type?: 'upper' | 'lower' | 'both'; lesson_type?: string; subgroup?: '1' | '2' | 'both' }[] };
type Member = { user_id: string; first_name: string; username?: string; role: Role };
const ROLE: Record<Role, string> = { admin: 'Админ', editor: 'Редактор', member: 'Участник' };
const lbl = 'mb-2 mt-8 px-1 text-xs font-medium uppercase tracking-wider text-muted';
const box = 'divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card';

function Profile({ me, groups, g, bot, subjects, onDeleteSubject, onDeleteGroup, onPick, onAdd, onProfileChange, onGroupChange }: { me: User; groups: Group[]; g: Group; bot: string | null; subjects: Subject[]; onDeleteSubject: (id: number) => void; onDeleteGroup: () => void; onPick: (g: Group) => void; onAdd: () => void; onProfileChange: (u: User) => void; onGroupChange: (g: Group) => void }) {
  const [code, setCode] = useState(''), [members, setMembers] = useState<Member[]>([]);
  const [showQr, setShowQr] = useState(false);
  const [nickname, setNickname] = useState(me.display_name ?? ''), [groupName, setGroupName] = useState(g.name);
  const [catalog, setCatalog] = useState<ScheduleInstitute[]>([]), [catalogLoading, setCatalogLoading] = useState(false), [catalogRefreshing, setCatalogRefreshing] = useState(false), [institute, setInstitute] = useState(''), [groupSearch, setGroupSearch] = useState(''), [showGroupPicker, setShowGroupPicker] = useState(false);
  const [schedule, setSchedule] = useState<ScheduleState | null>(null), [scheduleBusy, setScheduleBusy] = useState(false), [scheduleError, setScheduleError] = useState(''), [scheduleMessage, setScheduleMessage] = useState('');
  const [profileError, setProfileError] = useState(''), [groupError, setGroupError] = useState(''), [subjectError, setSubjectError] = useState(''), [deletingSubject, setDeletingSubject] = useState<number | null>(null), [deletingGroup, setDeletingGroup] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false), [deleteConfirmText, setDeleteConfirmText] = useState('');
  useEffect(() => { setNickname(me.display_name ?? ''); }, [me.display_name]);
  useEffect(() => { setGroupName(g.name); }, [g.id, g.name]);
  const saveNickname = async () => {
    try { const u = await api<User>('/me/profile', { method: 'PATCH', body: JSON.stringify({ display_name: nickname.trim() || null }) }); onProfileChange(u); setProfileError(''); }
    catch (e: any) { setProfileError(e.message); }
  };
  const saveGroupName = async () => {
    try { const next = await api<Group>('/groups/current', { method: 'PATCH', body: JSON.stringify({ name: groupName.trim() }) }); onGroupChange({ ...g, ...next }); setGroupError(''); }
    catch (e: any) { setGroupError(e.message); }
  };
  const admin = g.role === 'admin';
  useEffect(() => {
    api<ScheduleState>('/schedule/current').then(current => { setSchedule(current); setInstitute(current.schedule_institute ?? ''); setGroupSearch(current.schedule_group ?? ''); setShowGroupPicker(!current.schedule_group); }).catch(() => {});
    if (!admin) { setCatalog([]); setCatalogLoading(false); return; }
    let active = true;
    setCatalogLoading(true); setScheduleError('');
    let poll: ReturnType<typeof setInterval> | undefined;
    const loadCatalog = () => api<{ institutes: ScheduleInstitute[]; refreshing?: boolean }>('/schedule/catalog').then(r => {
      if (!active) return;
      setCatalog(r.institutes);
      setCatalogRefreshing(Boolean(r.refreshing));
      if (!r.refreshing && poll) { clearInterval(poll); poll = undefined; }
    }).catch(e => { if (active) setScheduleError(e.message); });
    loadCatalog().finally(() => {
      if (active) {
        setCatalogLoading(false);
        poll = setInterval(loadCatalog, 7000);
      }
    });
    return () => { active = false; if (poll) clearInterval(poll); };
  }, [admin, g.id]);
  const importSchedule = async (groupCode: string) => {
    setScheduleBusy(true); setScheduleError(''); setScheduleMessage('');
    try {
      const result = await api<{ institute: string; group: string; subjects_imported: number; lessons_imported: number }>('/schedule/import', {
        method: 'POST', body: JSON.stringify({ institute, group: groupCode })
      });
      const current = await api<ScheduleState>('/schedule/current');
      setSchedule(current);
      setInstitute(result.institute);
      setGroupSearch(groupCode);
      setShowGroupPicker(false);
      setScheduleMessage(`Расписание группы ${result.group} подключено.`);
    } catch (e: any) { setScheduleError(e.message); }
    finally { setScheduleBusy(false); }
  };
  const selectedInstitute = catalog.find(x => x.name === institute);
  const filteredGroups = (selectedInstitute?.groups ?? []).filter(x => x.toLowerCase().includes(groupSearch.trim().toLowerCase()));
  const load = useCallback(() => {
    if (!admin) return;
    api<{ code: string }>('/invite').then(r => setCode(r.code)).catch(() => {});
    api<Member[]>('/members').then(setMembers).catch(() => {});
  }, [admin, g.id]);
  useEffect(load, [load]);
  const text = `Дневник ДЗ${bot ? ' — @' + bot : ''}. Группа «${g.name}», код приглашения: ${code}`;
  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Дневник ДЗ', text, ...(bot ? { url: 'https://t.me/' + bot } : {}) });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        tg?.showAlert?.('Приглашение скопировано');
        return;
      }
      tg?.showAlert?.('Не удалось открыть меню отправки или скопировать приглашение');
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(text);
        tg?.showAlert?.('Приглашение скопировано');
      } catch {
        tg?.showAlert?.('Не удалось поделиться приглашением');
      }
    }
  };
  const renew = () => api<{ code: string }>('/invite', { method: 'POST' }).then(r => setCode(r.code));
  const setRole = (id: string, role: string) => api(`/members/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) }).then(load).catch(e => tg?.showAlert?.(e.message));
  const kick = (u: Member) => tg?.showConfirm(`Убрать ${u.first_name} из группы?`, (ok: boolean) => { if (ok) api(`/members/${u.user_id}`, { method: 'DELETE' }).then(load); });
  return <div className="fade space-y-4">
    <section className="rounded-2xl border border-line bg-card p-4"><div className="flex items-center gap-3">
      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent/10 text-xl font-semibold text-accent">{(me.display_name || me.first_name || '?').trim().slice(0,1).toUpperCase()}</div>
      <div className="min-w-0 flex-1"><h1 className="truncate text-xl font-semibold tracking-tight">{me.display_name || [me.first_name, me.last_name].filter(Boolean).join(' ')}</h1>
        <p className="mt-0.5 truncate text-sm text-muted">{me.username ? '@' + me.username : 'Имя из Telegram'}</p>
        <p className="mt-1 text-xs text-muted">Текущая группа: <span className="font-medium text-fg">{g.name}</span> · {ROLE[g.role]}</p></div>
    </div></section>
    <details className="rounded-2xl border border-line bg-card"><summary className="flex cursor-pointer list-none items-center justify-between px-4 py-4 font-medium"><span>Личные данные</span><span className="text-muted">⌄</span></summary><div className="border-t border-line p-4"><div className="mt-4 rounded-2xl border border-line bg-card p-4">
      <label className="mb-2 block text-sm text-muted">Как тебя показывать в приложении</label>
      <div className="flex gap-2"><input value={nickname} onChange={e => setNickname(e.target.value)} maxLength={40} placeholder={me.first_name} className={field + ' min-w-0'} /><button onClick={saveNickname} className="shrink-0 rounded-xl bg-accent px-3 text-sm text-white">Сохранить</button></div>
      {profileError && <p className="mt-2 text-sm text-red-500">{profileError}</p>}
    </div></div></details>    <details className="rounded-2xl border border-line bg-card"><summary className="flex cursor-pointer list-none items-center justify-between px-4 py-4 font-medium"><span>Мои группы</span><span className="text-muted">⌄</span></summary><div className="border-t border-line p-4"><div className="mt-4 rounded-2xl border border-line bg-card p-4">
      <div className="flex items-center justify-between gap-3"><div className="min-w-0"><div className="text-xs text-muted">Текущая группа</div><div className="truncate text-lg font-semibold">{g.name}</div></div><span className="shrink-0 rounded-full bg-accent/10 px-3 py-1 text-xs font-medium text-accent">{ROLE[g.role]}</span></div>
      {admin && <div className="mt-3 border-t border-line pt-3"><label className="mb-2 block text-sm text-muted">Название группы в приложении</label><div className="flex gap-2"><input value={groupName} onChange={e => setGroupName(e.target.value)} maxLength={60} className={field + ' min-w-0'} /><button onClick={saveGroupName} className="shrink-0 rounded-xl bg-accent px-3 text-sm text-white">Сохранить</button></div>{groupError && <p className="mt-2 text-sm text-red-500">{groupError}</p>}</div>}
    </div>
    <details className="mt-5 rounded-2xl border border-line bg-card">
      <summary className="cursor-pointer list-none px-4 py-4 font-medium">Переключить группу <span className="float-right text-muted">⌄</span></summary>
      <div className="border-t border-line">
        {groups.map(x => <button key={x.id} onClick={() => onPick(x)} className="flex w-full items-center justify-between px-4 py-3 text-left">
          <span className={x.id === g.id ? 'font-medium' : ''}>{x.name}</span>
          <span className={`text-xs ${x.id === g.id ? 'text-accent' : 'text-muted'}`}>{x.id === g.id ? '● ' : ''}{ROLE[x.role]}</span></button>)}
        <button onClick={onAdd} className="w-full px-4 py-3 text-left text-accent">＋ Создать группу или войти по коду</button>
      </div>
    </details></div></details>    <details className="rounded-2xl border border-line bg-card"><summary className="flex cursor-pointer list-none items-center justify-between px-4 py-4 font-medium"><span>Учёба и расписание</span><span className="text-muted">⌄</span></summary><div className="border-t border-line p-4"><details className="mt-5 rounded-2xl border border-line bg-card">
      <summary className="cursor-pointer list-none px-4 py-4 font-medium">Предметы группы · {subjects.length} <span className="float-right text-muted">⌄</span></summary>
      <div className="border-t border-line p-4">
        <p className="mb-3 text-xs text-muted">Здесь можно удалить случайно добавленные вручную предметы. Предметы из расписания управляются автоматически.</p>
        {subjects.filter(s => s.source !== 'schedule').length === 0
          ? <p className="text-sm text-muted">Вручную добавленных предметов нет.</p>
          : <div className="space-y-2">{subjects.filter(s => s.source !== 'schedule').map(s => <div key={s.id} className="flex items-center justify-between gap-3 rounded-xl bg-bg px-3 py-2.5">
              <span className="min-w-0 text-sm">{subjectLabel(s.name)}</span>
              <button disabled={deletingSubject === s.id} onClick={() => {
                const remove = async (ok: boolean) => {
                  if (!ok) return;
                  setDeletingSubject(s.id); setSubjectError('');
                  try { await api('/subjects/' + s.id, { method: 'DELETE' }); onDeleteSubject(s.id); }
                  catch (e: any) { setSubjectError(e.message); }
                  finally { setDeletingSubject(null); }
                };
                if (tg?.showConfirm) tg.showConfirm('Удалить предмет «' + s.name + '»? Сами задания сохранятся, а название предмета останется в них как текст.', remove);
                else remove(window.confirm('Удалить предмет «' + s.name + '»?'));
              }} className="shrink-0 text-sm text-red-500 disabled:opacity-50">{deletingSubject === s.id ? '…' : 'Удалить'}</button>
            </div>)}</div>}
        {subjectError && <p className="mt-3 text-sm text-red-500">{subjectError}</p>}
      </div>
    </details>
    <h3 className={lbl}>Расписание группы</h3>
    <div className="rounded-2xl border border-line bg-card p-4">
      {schedule?.schedule_group
        ? <><div className="font-medium">{schedule.schedule_group}</div><div className="mt-1 text-xs text-muted">{schedule.schedule_institute}</div><p className="mt-2 text-xs text-muted">Пары на конкретную дату смотри в календаре — с учётом недели и подгруппы.</p></>
        : <p className="text-sm text-muted">Администратор группы ещё не подключил расписание МИСИС.</p>}
    </div></div></details>    {admin && <details className="rounded-2xl border border-line bg-card"><summary className="flex cursor-pointer list-none items-center justify-between px-4 py-4 font-medium"><span>Управление группой</span><span className="text-muted">⌄</span></summary><div className="space-y-4 border-t border-line p-4">
      <details className="mt-5 rounded-2xl border border-line bg-card">
        <summary className="cursor-pointer list-none px-4 py-4 font-medium">Настройка расписания МИСИС <span className="float-right text-muted">⌄</span></summary>
        <div className="border-t border-line p-4">
        {schedule?.schedule_group && !showGroupPicker
          ? <div className="mb-3 rounded-xl bg-accent/5 p-3">
              <div className="text-sm font-medium">{schedule.schedule_group}</div>
              <div className="mt-1 text-xs text-muted">{schedule.schedule_institute}</div>
              {schedule.schedule_synced_at && <div className="mt-1 text-xs text-muted">Обновлено: {new Date(schedule.schedule_synced_at).toLocaleDateString('ru-RU')}</div>}
              <button onClick={() => { setShowGroupPicker(true); setInstitute(schedule.schedule_institute ?? ''); setGroupSearch(''); }} className="mt-3 text-sm font-medium text-accent">Изменить учебную группу</button>
            </div>
          : <div className="mb-3 rounded-xl bg-bg p-3 text-sm text-muted">
              {schedule?.schedule_group ? 'Выбери другую группу из каталога.' : 'Учебная группа ещё не привязана. Выбери институт и найди свою группу.'}
            </div>}
        {(!schedule?.schedule_group || showGroupPicker) && <>
          <label className="mb-1 block text-xs text-muted">Институт</label>
          {catalogLoading
            ? <div className="rounded-xl bg-bg px-3 py-4 text-sm text-muted">Подключаю сохранённый каталог расписания…</div>
            : <><select value={institute} onChange={e => { setInstitute(e.target.value); setGroupSearch(''); }} className={field + ' mb-3'}>
              <option value="">Сначала выбери институт</option>
              {catalog.map(item => <option key={item.name} value={item.name}>{item.name}{item.status === 'error' ? ' · ошибка обновления' : ` · ${item.groups.length} групп`}</option>)}
            </select>
            <input value={groupSearch} onChange={e => setGroupSearch(e.target.value)} disabled={!institute} placeholder={institute ? 'Найти группу по коду…' : 'Сначала выбери институт'} className={field + ' mb-2 disabled:opacity-50'} />
            <div className="max-h-52 overflow-y-auto rounded-xl border border-line">
            {!institute ? <p className="p-3 text-sm text-muted">Выбери институт, затем введи код своей учебной группы.</p>
              : !selectedInstitute?.groups.length ? <p className="p-3 text-sm text-muted">{selectedInstitute?.error || (catalogRefreshing ? 'Каталог этого института обновляется…' : 'В сохранённом каталоге пока нет групп')}</p>
              : !filteredGroups.length ? <p className="p-3 text-sm text-muted">Ничего не найдено</p>
              : filteredGroups.map(code => <button key={code} disabled={scheduleBusy} onClick={() => importSchedule(code)} className={`block w-full border-b border-line px-3 py-2.5 text-left text-sm last:border-0 disabled:opacity-50 ${schedule?.schedule_group === code ? 'bg-accent/10 text-accent font-medium' : ''}`}>{code}{schedule?.schedule_group === code ? ' · выбрана' : ''}</button>)}
            </div></>}
          {schedule?.schedule_group && <button onClick={() => setShowGroupPicker(false)} className="mt-2 text-sm text-muted">Отмена</button>}
        </>}
        <p className="mt-2 text-xs text-muted">Расписание загружается отдельно. Список предметов для заданий не засоряется названиями из Excel.</p>
        {catalogRefreshing && <p className="mt-2 text-xs text-muted">Каталог обновляется в фоне. Существующие данные остаются доступны.</p>}{scheduleBusy && <p className="mt-2 text-sm text-muted">Подключаю сохранённое расписание…</p>}
        {scheduleMessage && <p className="mt-2 text-sm text-emerald-600">{scheduleMessage}</p>}
        {scheduleError && <p className="mt-2 text-sm text-red-500">{scheduleError}</p>}
        </div>
      </details>
      <details className="mt-5 rounded-2xl border border-line bg-card">
        <summary className="cursor-pointer list-none px-4 py-4 font-medium">Приглашение в группу <span className="float-right text-muted">⌄</span></summary>
        <div className="border-t border-line p-4">
        <div className="text-2xl font-semibold tracking-widest text-accent">{code || '…'}</div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm"><button onClick={share} className="rounded-xl bg-accent px-4 py-2.5 font-medium text-white">Поделиться</button><button onClick={renew} className="text-muted">Новый код</button></div>
        <button type="button" onClick={() => setShowQr(value => !value)} disabled={!code || !bot} className="mt-4 w-full rounded-xl border border-line bg-bg px-4 py-3 text-sm font-medium disabled:opacity-50">{showQr ? 'Скрыть QR-код' : 'Сгенерировать QR-код'}</button>
        {showQr && bot && code && <div className="mt-4 flex flex-col items-center rounded-2xl bg-white p-4 text-center">
          <img src={`https://api.qrserver.com/v1/create-qr-code/?size=280x280&margin=12&data=${encodeURIComponent(`https://t.me/${bot}?startapp=join_${code}`)}`} alt={`QR-код для вступления в группу ${g.name}`} width="280" height="280" className="h-64 w-64 max-w-full" />
          <p className="mt-3 text-sm font-medium text-gray-900">Отсканируй камерой телефона</p>
          <p className="mt-1 text-xs text-gray-600">Дневник откроется сразу, а группа добавится автоматически.</p>
        </div>}
        {!bot && <p className="mt-2 text-xs text-muted">QR-код недоступен: не настроено имя Telegram-бота.</p>}
        </div>
      </details>
      <details className="mt-5 rounded-2xl border border-line bg-card">
        <summary className="cursor-pointer list-none px-4 py-4 font-medium">Участники · {members.length} <span className="float-right text-muted">⌄</span></summary>
        <div className="border-t border-line">
      <div className={box}>{members.map(u => <div key={u.user_id} className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="min-w-0"><div className="truncate">{u.first_name}</div>{u.username && <div className="text-xs text-muted">@{u.username}</div>}</div>
        {String(u.user_id) === String(me.id) ? <span className="text-xs text-muted">вы</span> :
          <div className="flex shrink-0 items-center gap-3">
            <select value={u.role} onChange={e => setRole(u.user_id, e.target.value)} className="rounded-lg border border-line bg-bg px-2 py-1 text-sm">
              {(Object.keys(ROLE) as Role[]).map(r => <option key={r} value={r}>{ROLE[r]}</option>)}</select>
            <button onClick={() => kick(u)} className="text-sm text-red-500">✕</button></div>}
      </div>)}</div></div></details></div></details>}    {admin && <details className="rounded-2xl border border-line bg-card"><summary className="flex cursor-pointer list-none items-center justify-between px-4 py-4 text-sm text-muted"><span>Дополнительные действия</span><span>⌄</span></summary><div className="border-t border-line p-4">
      <p className="text-sm font-medium">Удаление группы</p><p className="mt-1 text-xs leading-relaxed text-muted">Будут удалены группа, участники, задания, расписание и уведомления. Отменить это действие нельзя.</p>
      {!deleteConfirmOpen ? <button type="button" onClick={() => { setDeleteConfirmText(''); setDeleteConfirmOpen(true); }} className="mt-3 text-sm text-muted underline underline-offset-4">Перейти к удалению группы</button>
      : <div className="mt-3 space-y-3 rounded-xl bg-bg p-3"><p className="text-sm">Чтобы продолжить, введи точное название группы: <strong>{g.name}</strong></p>
        <input value={deleteConfirmText} onChange={e => setDeleteConfirmText(e.target.value)} placeholder="Название группы" className={field} />
        <div className="flex gap-2"><button type="button" onClick={() => { setDeleteConfirmOpen(false); setDeleteConfirmText(''); }} className="flex-1 rounded-xl border border-line px-3 py-2.5 text-sm">Отмена</button>
          <button type="button" disabled={deletingGroup || deleteConfirmText.trim() !== g.name} onClick={async () => { setDeletingGroup(true); setGroupError(''); try { await api('/groups/current', { method: 'DELETE' }); onDeleteGroup(); } catch (e: any) { setGroupError(e.message); } finally { setDeletingGroup(false); } }} className="flex-1 rounded-xl bg-red-600 px-3 py-2.5 text-sm font-medium text-white disabled:opacity-40">{deletingGroup ? 'Удаляю…' : 'Удалить группу'}</button></div>
        {groupError && <p className="text-sm text-red-500">{groupError}</p>}</div>}
    </div></details>}
  </div>;
}

type CalendarEvent = { id: string; title: string; body: string; scheduled_at: string; created_at: string; read_at: string | null };
type ExamEntry = { date: string; time: string; subject: string; teacher?: string; room?: string; subgroup?: '1' | '2' | 'both' };
type ExamSchedule = { status: 'ready' | 'no_exams' | 'institute_missing' | 'group_missing' | 'group_not_linked'; exams: ExamEntry[]; source_updated_at?: string | null; source?: string };

function Cal({ subjects, onOpen, onCreateHomework, onLessonHomework, onCreateEvent, onEditEvent, isAdmin, rev }: { subjects: Subject[]; onOpen: (h: HW) => void; onCreateHomework: (date: string) => void; onLessonHomework: (date: string, subject: string) => void; onCreateEvent: (date: string) => void; onEditEvent: (event: CalendarEvent) => void; isAdmin: boolean; rev: number }) {
  const [m, setM] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [sel, setSel] = useState(iso(new Date())), [items, setItems] = useState<HW[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [schedule, setSchedule] = useState<ScheduleState | null>(null);
  const [examSchedule, setExamSchedule] = useState<ExamSchedule | null>(null);
  const [eventError, setEventError] = useState(''), [homeworkError, setHomeworkError] = useState('');
  const [subgroupFilter, setSubgroupFilter] = useState<'all' | '1' | '2'>('all');
  useEffect(() => {
    const last = new Date(m.getFullYear(), m.getMonth() + 1, 0);
    const from = iso(m), to = iso(last);
    setHomeworkError('');
    api<HW[]>(`/homework?from=${from}&to=${to}`).then(setItems).catch((error: Error) => setHomeworkError(error.message || 'Не удалось загрузить задания'));
    api<CalendarEvent[]>(`/events?from=${from}&to=${to}`).then(setEvents).catch(() => {});
  }, [m, rev]);
  useEffect(() => { api<ScheduleState>('/schedule/current').then(setSchedule).catch(() => {}); }, [rev]);
  useEffect(() => { api<ExamSchedule>('/exams/current').then(setExamSchedule).catch(() => setExamSchedule(null)); }, [rev]);
  const off = (m.getDay() + 6) % 7, daysInMonth = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(off).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  const key = (d: number) => iso(new Date(m.getFullYear(), m.getMonth(), d));
  const shift = (n: number) => setM(new Date(m.getFullYear(), m.getMonth() + n, 1));
  const todayKey = iso(new Date());
  const holidayForDate = (date: Date) => getRussianHoliday(iso(date));
  const selectedDate = new Date(sel + 'T12:00:00');
  useEffect(() => setSubgroupFilter('all'), [schedule?.schedule_group]);
  // Учебная неделя: неделя, в которую попадает 1 сентября (понедельник на/до 1 сентября), — верхняя.
  // Дальше недели чередуются каждый понедельник. Нечётный номер = верхняя.
  const academicWeekNumber = (date: Date) => {
    const startYear = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
    const sep1 = new Date(Date.UTC(startYear, 8, 1));
    const monday = new Date(sep1);
    monday.setUTCDate(sep1.getUTCDate() - ((sep1.getUTCDay() + 6) % 7));
    const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.max(1, Math.floor((current - monday.getTime()) / 604800000) + 1);
  };
  // Week 1 is upper; parity changes every Monday.
  // The week is fixed by the date; there is no manual switch.
  const weekTypeForDate = (date: Date) => academicWeekNumber(date) % 2 ? 'upper' : 'lower';
  const weekType = weekTypeForDate(selectedDate);
  const weekdayIndex = (value: string) => {
    const v = value.toLowerCase().replace(/ё/g, 'е').replace(/\./g, '').trim();
    const names = [['вс','воскресенье'],['пн','понедельник'],['вт','вторник'],['ср','среда'],['чт','четверг'],['пт','пятница'],['сб','суббота']];
    return names.findIndex(parts => parts.some(part => v === part || v.startsWith(part)));
  };
  // Расписание первого семестра не переносим на январь и далее:
  // январь — экзаменационный период, расписание второго семестра пока неизвестно.
  const scheduleAppliesToDate = (date: Date) => date.getFullYear() < 2027 && (date.getMonth() >= 8 || date.getMonth() <= 5);
  const scheduleUnavailableMessage = (date: Date) => {
    if (date.getFullYear() === 2027 && date.getMonth() === 0) {
      if (examSchedule?.status === 'ready') return 'Экзаменационный период. Ниже показаны экзамены из официального расписания группы.';
      if (examSchedule?.status === 'no_exams') return 'Официальный файл найден, но экзамены для этой группы в нём не указаны.';
      if (examSchedule?.status === 'group_missing') return 'Эта группа не найдена в опубликованном расписании экзаменов. Даты не подставляются автоматически.';
      if (examSchedule?.status === 'institute_missing') return 'Не найден файл экзаменационного расписания для выбранного института.';
      if (examSchedule?.status === 'group_not_linked') return 'Сначала выберите институт и группу в настройках расписания.';
      return 'Загружаю официальное расписание экзаменов…';
    }
    return 'Расписание второго семестра пока не опубликовано. Здесь появятся только подтверждённые занятия.';
  };
  const lessonsForDate = (date: Date) => !scheduleAppliesToDate(date) || holidayForDate(date) ? [] : (schedule?.lessons ?? []).filter(lesson =>
    weekdayIndex(lesson.weekday) === date.getDay() &&
    (!lesson.week_type || lesson.week_type === 'both' || lesson.week_type === weekTypeForDate(date)) &&
    (subgroupFilter === 'all' || !lesson.subgroup || lesson.subgroup === 'both' || lesson.subgroup === subgroupFilter)
  ).sort((a,b) => a.time_label.localeCompare(b.time_label, 'ru', { numeric: true }));
  const dayLessons = lessonsForDate(selectedDate);
  const dayItems = items.filter(h => h.due_date === sel);
  const dayEvents = events.filter(event => iso(new Date(event.scheduled_at)) === sel);
  const dayExams = (examSchedule?.exams ?? []).filter(exam => exam.date === sel);
  const hideEvent = async (id: string) => {
    try { await api('/events/' + id + '/hide', { method: 'PATCH' }); setEvents(prev => prev.filter(x => x.id !== id)); setEventError(''); }
    catch (e: any) { setEventError(e.message); }
  };
  const deleteEvent = async (id: string) => {
    if (!isAdmin) return;
    const remove = async (ok: boolean) => {
      if (!ok) return;
      try { await api('/events/' + id, { method: 'DELETE' }); setEvents(prev => prev.filter(x => x.id !== id)); setEventError(''); }
      catch (e: any) { setEventError(e.message); }
    };
    if (tg?.showConfirm) tg.showConfirm('Удалить событие у всех участников?', remove);
    else remove(window.confirm('Удалить событие у всех участников?'));
  };
  return <div className="fade">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-3xl font-semibold tracking-tight first-letter:uppercase">{m.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')}</h1>
        <div className="flex text-2xl text-accent"><button onClick={() => shift(-1)} className="px-3">‹</button><button onClick={() => shift(1)} className="px-3">›</button></div>
      </div>
      {m.getFullYear() === 2027 && m.getMonth() === 0 && <div className="mb-3 rounded-xl border border-line bg-card px-3 py-2.5"><div className="text-sm font-semibold">Экзаменационный период</div><div className="mt-0.5 text-xs text-muted">{scheduleUnavailableMessage(new Date(2027, 0, 1))}</div>{examSchedule?.source_updated_at && <div className="mt-1 text-[11px] text-muted">Источник обновлён: {examSchedule.source_updated_at}</div>}</div>}
      <div className="grid grid-cols-7 text-center text-xs text-muted">{['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(d => <div key={d} className="py-2">{d}</div>)}</div>
      <div className="grid grid-cols-7 gap-y-1">{cells.map((d, i) => d === null ? <div key={i} /> : (
        <button key={i} onClick={() => setSel(key(d))} aria-label={`${key(d)}${items.some(h => h.due_date === key(d)) ? ', есть домашнее задание' : ''}${(examSchedule?.exams ?? []).some(exam => exam.date === key(d)) ? ', есть экзамен' : ''}${events.some(event => iso(new Date(event.scheduled_at)) === key(d)) ? ', есть событие' : ''}`} className={`calendar-day mx-auto flex h-11 w-11 flex-col items-center justify-center rounded-full text-[15px] ${(items.some(h => h.due_date === key(d)) || (examSchedule?.exams ?? []).some(exam => exam.date === key(d))) ? 'has-homework' : ''} ${events.some(event => iso(new Date(event.scheduled_at)) === key(d)) ? 'has-event' : ''} ${key(d) === sel ? 'is-selected bg-accent text-white' : holidayForDate(new Date(key(d) + 'T12:00:00')) ? 'font-medium text-muted' : key(d) === todayKey ? 'is-today font-semibold text-accent' : ''}`}>
          <span>{d}</span>
        </button>))}</div>
      <div className="mt-6">
        <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">{selectedDate.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}</h2><button onClick={() => onCreateHomework(sel)} className={primaryActionClass}>＋ Задание</button></div>
        {holidayForDate(selectedDate) && <div className="mb-3 rounded-xl border border-red-500/15 bg-red-500/5 px-3 py-2.5"><div className="text-sm font-medium text-red-600 dark:text-red-400">{holidayForDate(selectedDate)?.name}</div><div className="mt-0.5 text-xs text-muted">Официальный нерабочий день в России. Учебные пары не показываются.</div></div>}
        {schedule?.schedule_group && scheduleAppliesToDate(selectedDate) && <div className="mb-3 space-y-2">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-card p-2">
            <span className="px-2 text-xs font-medium text-muted">{weekType === 'upper' ? 'Верхняя неделя' : 'Нижняя неделя'}</span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-card p-2">
            <span className="px-2 text-xs font-medium text-muted">Подгруппа</span>
            <div className="flex rounded-lg bg-bg p-1">
              {([['all', 'Все'], ['1', '1'], ['2', '2']] as const).map(([value, label]) => <button key={value} onClick={() => setSubgroupFilter(value)} className={`rounded-md px-3 py-1.5 text-xs ${subgroupFilter === value ? 'bg-accent text-white' : 'text-muted'}`}>{label}</button>)}
            </div>
          </div>
        </div>}
        {!scheduleAppliesToDate(selectedDate) && selectedDate.getFullYear() >= 2027 && <div className="mb-3 rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-muted">{scheduleUnavailableMessage(selectedDate)}</div>}
        {!scheduleAppliesToDate(selectedDate) && selectedDate.getFullYear() < 2027 && schedule?.schedule_group && <div className="mb-3 rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-muted">На эту дату регулярное расписание не действует.</div>}
        {dayExams.length > 0 && <section className="mb-4">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Экзамены · {schedule?.schedule_group ?? 'группа'}</div>
          <div className="space-y-2">{dayExams.map((exam, i) => <div key={exam.date + exam.time + exam.subject + i} className="rounded-xl border border-line bg-card px-3 py-3">
            <div className="text-xs font-medium text-accent">{exam.time || 'Время не указано'}</div>
            <div className="mt-1 font-medium">{exam.subject}</div>
            {exam.teacher && <div className="mt-1 text-xs text-muted">{exam.teacher}</div>}
            {exam.room && <div className="mt-1 text-xs text-muted">Аудитория: {exam.room}</div>}
            {exam.subgroup && exam.subgroup !== 'both' && <div className="mt-1 text-xs text-muted">Подгруппа {exam.subgroup}</div>}
          </div>)}</div>
        </section>}
        {dayLessons.length > 0 && <section className="mb-4">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Пары по расписанию · {schedule?.schedule_group ?? 'группа не выбрана'}</div>
          <div className="space-y-2">{dayLessons.map((lesson, i) => <button type="button" key={lesson.id ?? i} onClick={() => onLessonHomework(sel, lesson.subject)} className="lesson-card block w-full rounded-xl border border-line bg-card px-3 py-3 text-left active:bg-line/60">
            <div className="text-xs font-medium text-accent">{lesson.time_label || 'Время не указано'}</div><div className="mt-1 font-medium">{lesson.subject}</div>{lesson.lesson_type && <div className="mt-1 text-xs font-medium text-accent">{lesson.lesson_type}</div>}{lesson.subgroup && lesson.subgroup !== 'both' && <div className="mt-1 text-xs text-muted">Подгруппа {lesson.subgroup}</div>}
            {(lesson.teacher || lesson.room) && <div className="mt-1 text-xs text-muted">{[lesson.teacher, lesson.room].filter(Boolean).join(' · ')}</div>}
          </button>)}</div>
        </section>}
        {homeworkError && <p role="alert" className="mb-2 rounded-xl border border-red-500/20 bg-red-500/5 px-3 py-2 text-sm text-red-500">Не удалось загрузить задания: {homeworkError}</p>}
        {eventError && <p className="mb-2 text-sm text-red-500">{eventError}</p>}
        {dayEvents.map(event => <div key={event.id} className="event-card mb-3 rounded-2xl border border-line bg-card p-4">
          <button type="button" onClick={() => isAdmin && onEditEvent(event)} disabled={!isAdmin} className="block w-full text-left disabled:cursor-default">
            <div className="text-xs font-medium text-pink-600 dark:text-pink-400">СОБЫТИЕ · {new Date(event.scheduled_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}{new Date(event.scheduled_at) < new Date() ? ' · прошло' : ''}</div>
            <div className="mt-1 font-medium">{event.title}</div>{event.body && <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{event.body}</p>}
            {isAdmin && <div className="mt-2 text-xs text-accent">Открыть и изменить →</div>}
          </button>
          <div className="mt-3 flex items-center justify-end gap-4 text-xs">
            <button onClick={() => hideEvent(event.id)} className="text-muted">Скрыть у себя</button>
            {isAdmin && <button onClick={() => deleteEvent(event.id)} className="text-red-500">Удалить у всех</button>}
          </div>
        </div>)}
        {dayItems.length > 0 && <List items={dayItems} subjects={subjects} onOpen={onOpen} />}
        {dayLessons.length === 0 && dayExams.length === 0 && dayEvents.length === 0 && dayItems.length === 0 && <p className="py-10 text-center text-sm text-muted">На эту дату пока нет пар, экзаменов, событий и заданий.</p>}
        {isAdmin && <button onClick={() => onCreateEvent(sel)} className="mt-4 w-full rounded-xl border border-line bg-card py-3 text-sm font-medium">＋ Общее событие на эту дату</button>}
      </div>
  </div>;
}

function Onboard({ onDone, onCancel }: { onDone: (g: Group) => void; onCancel?: () => void }) {
  const [mode, setMode] = useState<'new' | 'join'>('new'), [val, setVal] = useState(''), [err, setErr] = useState('');
  const go = async () => {
    try {
      const g = await api<Group>(mode === 'new' ? '/groups' : '/join', { method: 'POST', body: JSON.stringify(mode === 'new' ? { name: val } : { code: val }) });
      haptic('success'); onDone(g);
    } catch (e: any) { setErr(e.message); haptic('error'); }
  };
  return <div className="fade pt-16 text-center">
    <h1 className="text-2xl font-semibold tracking-tight">{onCancel ? 'Ещё одна группа' : 'Добро пожаловать'}</h1>
    <p className="mb-6 mt-2 text-muted">Создайте свою группу или войдите по коду от админа</p>
    <div className="mb-4 flex rounded-xl border border-line bg-card p-1">
      {([['new', 'Создать'], ['join', 'Войти по коду']] as const).map(([m, l]) => (
        <button key={m} onClick={() => { setMode(m); setVal(''); setErr(''); }} className={`flex-1 rounded-lg py-2 text-sm ${mode === m ? 'bg-accent text-white' : 'text-muted'}`}>{l}</button>))}</div>
    <input value={val} onChange={e => setVal(e.target.value)} maxLength={60} placeholder={mode === 'new' ? 'Название группы' : 'КОД'} className={field + (mode === 'join' ? ' text-center uppercase tracking-widest' : '')} />
    {err && <p className="mt-3 text-sm text-red-500">{err}</p>}
    <button onClick={go} className="mt-4 w-full rounded-xl bg-accent py-3 text-white">{mode === 'new' ? 'Создать группу' : 'Войти'}</button>
    {onCancel && <button onClick={onCancel} className="mt-4 text-muted">Отмена</button>}
  </div>;
}



function EventForm({ onDone, onCancel, initialDate, initial }: { onDone: () => void; onCancel: () => void; initialDate?: string | null; initial?: CalendarEvent | null }) {
  const makeDefault = () => {
    const d = initialDate ? new Date(initialDate + 'T12:00:00') : new Date(Date.now() + 3600000);
    if (!initialDate || initialDate === addDays(0)) d.setTime(Math.max(d.getTime(), Date.now() + 3600000));
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  };
  const toLocal = (value: string) => { const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
  const [title, setTitle] = useState(initial?.title ?? ''), [body, setBody] = useState(initial?.body ?? ''), [when, setWhen] = useState(() => initial?.scheduled_at ? toLocal(initial.scheduled_at) : makeDefault());
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    if (!title.trim()) return setErr('Добавь название события');
    if (!when || !Number.isFinite(new Date(when).getTime())) return setErr('Укажи дату и время события');
    setBusy(true); setErr('');
    try {
      await api(initial ? '/events/' + initial.id : '/events', { method: initial ? 'PUT' : 'POST', body: JSON.stringify({ title: title.trim(), body: body.trim(), scheduled_at: new Date(when).toISOString() }) });
      haptic('success'); onDone();
    } catch (e: any) { setErr(e.message); haptic('error'); } finally { setBusy(false); }
  };
  return <div className="fade space-y-3">
    <div className="flex items-center gap-3"><button onClick={onCancel} className="text-accent">‹ Назад</button><h1 className="text-3xl font-semibold tracking-tight">{initial ? 'Изменить событие' : 'Новое событие'}</h1></div>
    <p className="text-sm text-muted">{initial ? 'Изменения обновятся у всех участников группы, включая тех, кто уже прочитал событие.' : 'Событие появится у всех участников и в календаре на выбранные дату и время.'}</p>
    <input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder="Название события" className={field} />
    <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={2000} rows={5} placeholder="Описание и подробности" className={field + ' resize-none'} />
    <label className="block text-sm text-muted">Дата и время события</label>
    <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} className={field} />
    {err && <p className="text-sm text-red-500">{err}</p>}
    <button disabled={busy} onClick={submit} className="w-full rounded-xl bg-accent py-3 font-medium text-white disabled:opacity-50">{busy ? (initial ? 'Сохраняю…' : 'Публикую…') : (initial ? 'Сохранить изменения' : 'Опубликовать для группы')}</button>
    {initial && <button type="button" disabled={busy} onClick={() => {
      const remove = async (ok: boolean) => { if (!ok) return; setBusy(true); try { await api('/events/' + initial.id, { method: 'DELETE' }); haptic('success'); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
      if (tg?.showConfirm) tg.showConfirm('Удалить событие у всех участников группы?', remove); else remove(window.confirm('Удалить событие у всех участников группы?'));
    }} className="w-full py-2 text-sm text-red-500 disabled:opacity-50">Удалить событие у всех</button>}
  </div>;
}

function ReminderForm({ onDone, onCancel, initial, isAdmin }: { onDone: () => void; onCancel: () => void; initial?: NotificationItem; isAdmin: boolean }) {
  const makeDefault = () => { const d = new Date(Date.now()+3600000); d.setMinutes(Math.ceil(d.getMinutes()/5)*5,0,0); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
  const toLocal = (value?: string | null) => { if (!value) return makeDefault(); const d = new Date(value); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
  const [title, setTitle] = useState(initial?.title ?? ''), [body, setBody] = useState(initial?.body ?? '');
  const [when, setWhen] = useState(() => toLocal(initial?.scheduled_at)), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    if (!title.trim()) return setErr('Добавь заголовок напоминания');
    if (!when || new Date(when).getTime() <= Date.now()) return setErr('Выбери время в будущем');
    setBusy(true); setErr('');
    try {
      const editing = initial && initial.id !== 'new';
      await api(editing ? '/reminders/' + initial!.id : '/reminders', { method: editing ? 'PUT' : 'POST', body: JSON.stringify({ title: title.trim(), body: body.trim(), scheduled_at: new Date(when).toISOString() }) });
      haptic('success'); onDone();
    } catch (e: any) { setErr(e.message); haptic('error'); } finally { setBusy(false); }
  };
  return <div className="fade space-y-3">
    <div className="flex items-center gap-3"><button onClick={onCancel} className="text-accent">‹ Назад</button><h1 className="text-3xl font-semibold tracking-tight">Напоминание</h1></div>
    <p className="text-sm text-muted">{isAdmin ? 'Общее напоминание получат все участники группы в приложении и в личном чате бота. Чтобы бот мог написать участнику, ему нужно хотя бы один раз нажать Start в чате с ботом.' : 'Личное напоминание — его увидишь только ты.'}</p>
    <input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder="О чём напомнить?" className={field} />
    <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={1000} rows={4} placeholder="Подробности (необязательно)" className={field + ' resize-none'} />
    <label className="block text-sm text-muted">Когда напомнить</label>
    <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} className={field} />
    {err && <p className="text-sm text-red-500">{err}</p>}
    <button disabled={busy} onClick={submit} className="w-full rounded-xl bg-accent py-3 font-medium text-white disabled:opacity-50">{busy ? 'Сохраняю…' : initial ? 'Сохранить изменения' : 'Создать напоминание'}</button>
    {initial && initial.id !== 'new' && <div className="space-y-2">
      {initial.scheduled_at && new Date(initial.scheduled_at) <= new Date() && !initial.read_at && <button disabled={busy} onClick={async () => { setBusy(true); try { await api('/notifications/' + initial.id + '/read', { method: 'PATCH' }); haptic('success'); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }} className="w-full rounded-xl border border-line py-3 text-sm">Отметить как выполненное</button>}
      <button disabled={busy} onClick={async () => { if (!confirm('Удалить напоминание?')) return; setBusy(true); try { await api('/reminders/' + initial.id, { method: 'DELETE' }); haptic('success'); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }} className="w-full py-2 text-sm text-red-500">Удалить напоминание</button>
    </div>}
  </div>;
}

type NotificationItem = { id: string; homework_id: number | null; type: 'homework_created' | 'homework_updated' | 'homework_deleted' | 'custom_reminder' | 'group_event'; created_by?: string | null; broadcast_id?: string | null; title: string; body: string; created_at: string; scheduled_at?: string | null; read_at: string | null };
function Notifications({ rev, onUnreadChange, onOpen, onCreate, onCreateEvent, onEditReminder, onEditEvent, userId, isAdmin }: { rev: number; onUnreadChange: (n: number) => void; onOpen: (h: HW) => void; onCreate: () => void; onCreateEvent: () => void; onEditReminder: (item: NotificationItem) => void; onEditEvent: (item: NotificationItem) => void; userId: string; isAdmin: boolean }) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setLoading(true); setError('');
    api<{ items: NotificationItem[]; unread: number }>('/notifications')
      .then(r => { setItems(r.items); onUnreadChange(r.unread); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [onUnreadChange, rev]);
  useEffect(() => { load(); const timer = setInterval(load, 30000); return () => clearInterval(timer); }, [load]);
  const markRead = async (id: string) => {
    try {
      await api('/notifications/' + id + '/read', { method: 'PATCH' });
      setItems(prev => prev.map(x => x.id === id ? { ...x, read_at: new Date().toISOString() } : x));
      onUnreadChange(Math.max(0, items.filter(x => !x.read_at && (x.type !== 'custom_reminder' || !x.scheduled_at || new Date(x.scheduled_at) <= new Date())).length - 1));
    } catch (e: any) { setError(e.message); }
  };
  const openItem = async (item: NotificationItem) => {
    if (item.type === 'group_event') {
      if (isAdmin) onEditEvent(item);
      else if (!item.read_at) await markRead(item.id);
      return;
    }
    if (item.type === 'custom_reminder') {
      if (!item.created_by || String(item.created_by) === userId) onEditReminder(item);
      else if (!item.read_at) await markRead(item.id);
      return;
    }
    if (!item.read_at) await markRead(item.id);
    if (item.homework_id) {
      try { onOpen(await api<HW>(`/homework/${item.homework_id}`)); }
      catch { setError('Это задание уже недоступно'); }
    }
  };
  const hideNotification = async (id: string) => {
    try {
      await api('/notifications/' + id + '/hide', { method: 'PATCH' });
      const hidden = items.find(x => x.id === id);
      setItems(prev => prev.filter(x => x.id !== id));
      if (hidden && !hidden.read_at && (hidden.type !== 'custom_reminder' || !hidden.scheduled_at || new Date(hidden.scheduled_at) <= new Date())) {
        onUnreadChange(Math.max(0, items.filter(x => !x.read_at && (x.type !== 'custom_reminder' || !x.scheduled_at || new Date(x.scheduled_at) <= new Date())).length - 1));
      }
    } catch (e: any) { setError(e.message); }
  };
  const deleteEvent = (id: string) => {
    const remove = async (ok: boolean) => {
      if (!ok) return;
      try {
        await api('/events/' + id, { method: 'DELETE' });
        setItems(prev => prev.filter(x => x.id !== id));
      } catch (e: any) { setError(e.message); }
    };
    if (tg?.showConfirm) tg.showConfirm('Удалить событие у всех участников?', remove);
    else remove(window.confirm('Удалить событие у всех участников?'));
  };
  const markAll = async () => {
    try {
      await api('/notifications/read-all', { method: 'PATCH' });
      setItems(prev => prev.map(x => !x.scheduled_at || new Date(x.scheduled_at) <= new Date() ? ({ ...x, read_at: x.read_at || new Date().toISOString() }) : x));
      onUnreadChange(0);
    } catch (e: any) { setError(e.message); }
  };
  const unreadCount = items.filter(x => !x.read_at && (x.type !== 'custom_reminder' || !x.scheduled_at || new Date(x.scheduled_at) <= new Date())).length;
  const typeLabel = (item: NotificationItem) => item.type === 'group_event' ? 'Событие' : item.type === 'custom_reminder' ? 'Напоминание' : 'Задание';
  return <div className="fade">
    <div className="mb-5 flex items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold tracking-tight">Уведомления</h1>
    </div>
    <div className="mb-4 flex gap-2">
      {isAdmin && <button onClick={onCreateEvent} className="flex-1 rounded-xl border border-line bg-card px-3 py-3 text-sm font-medium active:bg-line/60">＋ Общее событие</button>}
      <button onClick={onCreate} className="flex-1 rounded-xl border border-line bg-card px-3 py-3 text-sm font-medium active:bg-line/60">＋ {isAdmin ? 'Общее напоминание' : 'Личное напоминание'}</button>
    </div>
    {!!unreadCount && <div className="mb-3 text-right"><button onClick={markAll} className="text-sm text-accent">Прочитать все</button></div>}
    {error && <p className="mb-3 text-sm text-red-500">{error}</p>}
    {loading ? <p className="py-12 text-center text-muted">Загрузка…</p>
      : !items.length ? <div className="py-16 text-center text-muted"><div className="mb-3 flex justify-center text-muted"><Ico><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></Ico></div>Уведомлений пока нет</div>
      : <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
        {items.map(item => <div key={item.id} className={`px-4 py-4 ${item.read_at ? 'opacity-65' : 'bg-accent/5'}`}>
          <button onClick={() => openItem(item)} className="block w-full text-left">
            <div className="flex items-start gap-3">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.read_at || (item.type === 'custom_reminder' && item.scheduled_at && new Date(item.scheduled_at)>new Date()) ? 'bg-transparent' : 'bg-accent'}`} />
              <span className="min-w-0 flex-1">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-muted">{typeLabel(item)}</span>
                <span className="block font-medium">{item.title}</span>
                {item.body && <span className="mt-1 block text-sm text-muted">{item.body}</span>}
                <span className="mt-2 block text-xs text-muted">{item.type === 'custom_reminder' && item.scheduled_at ? (new Date(item.scheduled_at)>new Date()?'Запланировано на ':'Напомнить: ') : ''}{new Date(item.scheduled_at || item.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{(item.type === 'group_event' || item.type === 'custom_reminder') && item.scheduled_at && new Date(item.scheduled_at) < new Date() ? ' · прошло' : ''}</span>
                {item.type === 'group_event' && isAdmin && <span className="mt-1 block text-xs text-accent">Открыть и изменить →</span>}
                {item.type === 'custom_reminder' && (!item.created_by || String(item.created_by) === userId) && <span className="mt-1 block text-xs text-accent">Открыть и изменить →</span>}
                {(item.type === 'homework_created' || item.type === 'homework_updated') && item.homework_id && <span className="mt-1 block text-xs text-accent">Открыть задание →</span>}
              </span>
            </div>
          </button>
          <div className="mt-3 flex justify-end gap-4 text-xs">
            <button onClick={() => hideNotification(item.id)} className="text-muted">Убрать из списка</button>
            {item.type === 'group_event' && isAdmin && <button onClick={() => deleteEvent(item.id)} className="text-red-500">Удалить у всех</button>}
          </div>
        </div>)}
      </div>}
  </div>;
}
const Ico = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
const NAV: [Tab, string, ReactNode][] = [
  ['assignments', 'Задания', <path d="M3 10.5 12 3l9 7.5M5 9v12h14V9M9 21v-7h6v7" />],
  ['cal', 'Календарь', <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></>],
  ['notifications', 'Уведомления', <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>],
  ['me', 'Профиль', <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></>],
];

export default function App() {
  const [me, setMe] = useState<{ user: User; groups: Group[]; bot: string | null } | null>(null), [fatal, setFatal] = useState('');
  const [g, setG] = useState<Group | null>(null), [adding, setAdding] = useState(false);
  const [subjects, setSubjects] = useState<Subject[]>([]), [tab, setTab] = useState<Tab>('assignments');
  const [open, setOpen] = useState<HW | null>(null), [edit, setEdit] = useState(false), [rev, setRev] = useState(0), [unread, setUnread] = useState(0);
  const [reminderEdit, setReminderEdit] = useState<NotificationItem | null>(null);
  const [eventEditing, setEventEditing] = useState<CalendarEvent | null>(null);
  const [eventReturnTab, setEventReturnTab] = useState<Tab>('cal');
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [homeworkSubject, setHomeworkSubject] = useState<string | null>(null);
  const [eventCreate, setEventCreate] = useState(false), [eventDate, setEventDate] = useState<string | null>(null), [homeworkDate, setHomeworkDate] = useState<string | null>(null);

  const pick = (x: Group) => {
    gid = x.id; try { localStorage.setItem('gid', String(x.id)); } catch {}
    setG(x); setSubjects([]); setOpen(null); setEdit(false); setAdding(false); setReminderEdit(null); setEventCreate(false); setEventDate(null); setHomeworkDate(null); setTab('assignments'); setRev(r => r + 1);
  };
  useEffect(() => {
    tg?.ready(); tg?.expand();
    const root = document.documentElement;
    const syncTelegramLayout = () => {
      const fullscreen = Boolean(tg?.isFullscreen);
      const safe = tg?.safeAreaInset ?? {};
      const content = tg?.contentSafeAreaInset ?? {};
      const safeTop = Math.max(0, Number(safe.top) || 0);
      const contentTop = Math.max(0, Number(content.top) || 0);
      const reportedSafeBottom = Math.max(0, Number(safe.bottom) || 0);
      const contentBottom = Math.max(0, Number(content.bottom) || 0);
      // Android WebViews on older Telegram builds may report zero for the system navigation inset.
      const androidFallback = String(tg?.platform ?? '').startsWith('android') ? 24 : 0;
      const topClearance = contentTop || (fullscreen ? safeTop : 0);
      const bottomClearance = Math.max(reportedSafeBottom, contentBottom, androidFallback);
      root.style.setProperty('--app-tg-content-top', topClearance + 'px');
      root.style.setProperty('--app-tg-safe-bottom', bottomClearance + 'px');
      root.dataset.telegramFullscreen = fullscreen ? 'true' : 'false';
    };
    const theme = () => (root.dataset.theme = tg?.colorScheme === 'dark' ? 'dark' : 'light');
    syncTelegramLayout(); theme();
    tg?.onEvent?.('themeChanged', theme);
    tg?.onEvent?.('fullscreenChanged', syncTelegramLayout);
    tg?.onEvent?.('safeAreaChanged', syncTelegramLayout);
    tg?.onEvent?.('contentSafeAreaChanged', syncTelegramLayout);
    tg?.onEvent?.('viewportChanged', syncTelegramLayout);
    if (!tg?.initData) return setFatal('Откройте приложение через Telegram-бота');
    api<{ user: User; groups: Group[]; bot: string | null }>('/me').then(async r => {
      const queryInviteCode = new URLSearchParams(window.location.search).get('join')?.trim();
      const startParam = String(tg?.initDataUnsafe?.start_param ?? '').trim();
      const startInviteCode = startParam.match(/^join_([a-f0-9]{8})$/i)?.[1];
      const inviteCode = (queryInviteCode || startInviteCode)?.trim().toUpperCase();
      if (inviteCode) {
        try {
          const joined = await api<Group>('/join', { method: 'POST', body: JSON.stringify({ code: inviteCode }) });
          setMe({ ...r, groups: [...r.groups.filter(x => x.id !== joined.id), joined] });
          window.history.replaceState({}, '', window.location.pathname);
          pick(joined);
          return;
        } catch (e: any) {
          setMe(r);
          setFatal('Не удалось вступить в группу по QR-коду: ' + (e.message || 'проверь приглашение'));
          return;
        }
      }
      setMe(r);
      let saved = 0; try { saved = Number(localStorage.getItem('gid')); } catch {}
      const x = r.groups.find(y => y.id === saved) ?? r.groups[0];
      if (x) pick(x);
    }).catch(e => setFatal(e.message));
    return () => {
      tg?.offEvent?.('themeChanged', theme);
      tg?.offEvent?.('fullscreenChanged', syncTelegramLayout);
      tg?.offEvent?.('safeAreaChanged', syncTelegramLayout);
      tg?.offEvent?.('contentSafeAreaChanged', syncTelegramLayout);
      tg?.offEvent?.('viewportChanged', syncTelegramLayout);
      root.style.removeProperty('--app-tg-content-top');
      root.style.removeProperty('--app-tg-safe-bottom');
      delete root.dataset.telegramFullscreen;
    };
  }, []);
  useEffect(() => {
    if (!g) return;
    let active = true;
    api<Subject[]>('/subjects').then(result => { if (active) setSubjects(result); }).catch(() => {});
    return () => { active = false; };
  }, [g?.id, rev]);

  useEffect(() => {
    const isTextEntry = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
    const onFocus = (event: FocusEvent) => setKeyboardOpen(isTextEntry(event.target));
    const onBlur = () => requestAnimationFrame(() => setKeyboardOpen(isTextEntry(document.activeElement)));
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    return () => { document.removeEventListener('focusin', onFocus); document.removeEventListener('focusout', onBlur); };
  }, []);

  const openHomework = useCallback((h: HW) => { const active = document.activeElement; if (active instanceof HTMLElement) active.blur(); setKeyboardOpen(false); setOpen(h); }, []);
  const updateUnread = useCallback((n: number) => setUnread(n), []);
  useEffect(() => { if (g) api<{ items: NotificationItem[]; unread: number }>('/notifications').then(r => setUnread(r.unread)).catch(() => {}); }, [g, rev]);
  const back = useCallback(() => { if (adding) setAdding(false); else if (homeworkDate) setHomeworkDate(null); else if (eventEditing) setEventEditing(null); else if (eventCreate) { setEventCreate(false); setEventDate(null); } else if (reminderEdit) setReminderEdit(null); else if (edit) setEdit(false); else setOpen(null); }, [adding, homeworkDate, eventEditing, eventCreate, reminderEdit, edit]);
  useEffect(() => {
    const bb = tg?.BackButton; if (!bb) return;
    open || edit || reminderEdit || eventCreate || eventEditing || homeworkDate || (adding && g) ? bb.show() : bb.hide(); bb.onClick(back); return () => bb.offClick(back);
  }, [open, edit, reminderEdit, eventCreate, eventEditing, homeworkDate, adding, g, back]);

  if (fatal) return <p className="p-8 pt-24 text-center text-muted">{fatal}</p>;
  if (!me) return <p className="p-8 pt-24 text-center text-muted">Загрузка…</p>;
  if (!g || adding) return <div className="mx-auto max-w-xl px-4"><Onboard onCancel={g ? () => setAdding(false) : undefined}
    onDone={x => { setMe({ ...me, groups: [...me.groups.filter(y => y.id !== x.id), x] }); pick(x); }} /></div>;
  const done = () => { setRev(r => r + 1); setOpen(null); setEdit(false); setHomeworkDate(null); setTab('assignments'); };
  const reminderDone = () => { const destination = eventCreate || eventEditing ? eventReturnTab : 'notifications'; setRev(r => r + 1); setReminderEdit(null); setEventCreate(false); setEventEditing(null); setEventDate(null); setTab(destination); };
  const go = (t: Tab) => { setOpen(null); setEdit(false); setReminderEdit(null); setEventCreate(false); setEventEditing(null); setEventDate(null); setHomeworkDate(null); setTab(t); };

  return <div className="app-page mx-auto min-h-[100dvh] max-w-xl px-4 pb-[calc(8rem+max(env(safe-area-inset-bottom),var(--app-tg-safe-bottom,0px)))] pt-[calc(max(1.5rem,env(safe-area-inset-top))+var(--app-tg-content-top,0px))]">
    {keyboardOpen && <button type="button" onPointerDown={e => e.preventDefault()} onClick={() => { const active = document.activeElement; if (active instanceof HTMLElement) active.blur(); setKeyboardOpen(false); }} className="fixed right-4 top-[calc(max(0.75rem,env(safe-area-inset-top))+var(--app-tg-content-top,0px))] z-50 rounded-full border border-line bg-card px-4 py-2 text-sm font-medium shadow-lg">Готово</button>}
    {eventEditing ? <EventForm key={eventEditing.id} initial={eventEditing} onDone={reminderDone} onCancel={() => setEventEditing(null)} /> : eventCreate ? <EventForm key={eventDate ?? 'event'} initialDate={eventDate} onDone={reminderDone} onCancel={() => { setEventCreate(false); setEventDate(null); }} /> : homeworkDate ? <Form key={homeworkDate + (homeworkSubject ?? '')} subjects={subjects} defaultDate={homeworkDate} presetSubject={homeworkSubject ?? undefined} onDone={done} /> : reminderEdit ? <ReminderForm key={reminderEdit.id} initial={reminderEdit} isAdmin={g.role === 'admin'} onDone={reminderDone} onCancel={() => setReminderEdit(null)} />
      : open && edit ? <Form subjects={subjects} initial={open} onDone={done} />
      : open ? <Detail h={open} me={me.user} role={g.role} onEdit={() => setEdit(true)} onDeleted={done} />
      : tab === 'assignments' ? <All subjects={subjects} groupId={g.id} onOpen={openHomework} onCreate={() => { setHomeworkSubject(null); setHomeworkDate(addDays(1)); }} rev={rev} />
      : tab === 'cal' ? <Cal subjects={subjects} onOpen={openHomework} onCreateHomework={d => { setHomeworkSubject(null); setHomeworkDate(d); }} onLessonHomework={(d, subj) => { setHomeworkSubject(subj); setHomeworkDate(d); }} onCreateEvent={date => { setEventReturnTab('cal'); setEventDate(date); setEventCreate(true); }} onEditEvent={event => { setEventReturnTab('cal'); setEventEditing({ id: event.id, title: event.title, body: event.body, scheduled_at: event.scheduled_at || event.created_at, created_at: event.created_at, read_at: event.read_at }); }} isAdmin={g.role === 'admin'} rev={rev} />
      : tab === 'notifications' ? <Notifications rev={rev} onUnreadChange={updateUnread} onOpen={setOpen} userId={String(me.user.id)} isAdmin={g.role === 'admin'} onEditEvent={event => { setEventReturnTab('notifications'); setEventEditing({ id: event.id, title: event.title, body: event.body, scheduled_at: event.scheduled_at || event.created_at, created_at: event.created_at, read_at: event.read_at }); }} onCreateEvent={() => { setEventReturnTab('notifications'); setEventDate(addDays(0)); setEventCreate(true); }} onCreate={() => { setReminderEdit(null); setTab('notifications'); setReminderEdit({ id: 'new', homework_id: null, type: 'custom_reminder', title: '', body: '', created_at: new Date().toISOString(), scheduled_at: null, read_at: null }); }} onEditReminder={setReminderEdit} />
      
      : <Profile me={me.user} groups={me.groups} g={g} bot={me.bot} subjects={subjects} onDeleteSubject={id => setSubjects(prev => prev.filter(s => s.id !== id))} onDeleteGroup={() => { const remaining = me.groups.filter(x => x.id !== g.id); setMe({ ...me, groups: remaining }); setUnread(0); if (remaining.length) pick(remaining[0]); else { gid = 0; try { localStorage.removeItem('gid'); } catch {} setG(null); setSubjects([]); setOpen(null); setAdding(false); setTab('assignments'); } }} onPick={pick} onAdd={() => setAdding(true)}
          onProfileChange={u => setMe(prev => prev ? { ...prev, user: u } : prev)}
          onGroupChange={next => { setG(next); setMe(prev => prev ? { ...prev, groups: prev.groups.map(x => x.id === next.id ? next : x) } : prev); }} />}
    {!keyboardOpen && <nav className="app-bottom-nav fixed inset-x-0 bottom-0 border-t border-line bg-bg/85 backdrop-blur-xl" style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), var(--app-tg-safe-bottom, 0px))' }}>
      <div className="mx-auto grid max-w-xl grid-cols-4 items-center py-1.5">
        {NAV.map(([t, l, ic]) => <button key={t} onClick={() => go(t)} aria-label={l} className={`flex flex-col items-center gap-0.5 py-1.5 ${tab === t && !open ? 'text-accent' : 'text-muted'}`}>
          <span className="relative"><Ico>{ic}</Ico>{t === "notifications" && unread > 0 && <span className="absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] text-white">{unread > 9 ? "9+" : unread}</span>}</span><span className="hidden text-[10px] min-[380px]:block">{l}</span></button>)}
      </div></nav>}
  </div>;
}
