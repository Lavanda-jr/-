import { useCallback, useEffect, useState } from 'react';

const tg = (window as any).Telegram?.WebApp;
type HW = { id: number; subject_id: number; subject_name: string; due_date: string; description: string; teacher?: string | null; link?: string | null; author: string; created_by: string };
type Subject = { id: number; name: string };
type User = { id: string; first_name: string; last_name?: string; username?: string; role: 'admin' | 'user'; is_active: boolean };
type Tab = 'home' | 'cal' | 'all' | 'add' | 'me';

async function api<T = any>(path: string, opt: RequestInit = {}): Promise<T> {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json', Authorization: 'tma ' + (tg?.initData ?? '') } });
  if (r.status === 204) return undefined as T;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Ошибка запроса');
  return j;
}
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const label = (s: string) => {
  const diff = Math.round((+new Date(s + 'T00:00') - +new Date(iso(new Date()) + 'T00:00')) / 864e5);
  if (diff === 0) return 'Сегодня'; if (diff === 1) return 'Завтра'; if (diff === -1) return 'Вчера';
  return new Date(s + 'T00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
};
const haptic = (t: 'success' | 'error') => tg?.HapticFeedback?.notificationOccurred(t);

function List({ items, onOpen }: { items: HW[]; onOpen: (h: HW) => void }) {
  if (!items.length) return <p className="py-16 text-center text-muted">Заданий нет</p>;
  const groups = items.reduce((m, h) => m.set(h.due_date, [...(m.get(h.due_date) ?? []), h]), new Map<string, HW[]>());
  return <div className="fade space-y-6">{[...groups].map(([d, hs]) => (
    <section key={d}>
      <h3 className="mb-2 px-1 text-xs font-medium uppercase tracking-wider text-muted">{label(d)}</h3>
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
        {hs.map(h => (
          <button key={h.id} onClick={() => onOpen(h)} className="block w-full px-4 py-3 text-left active:bg-line/60">
            <div className="text-xs font-medium text-accent">{h.subject_name}</div>
            <div className="mt-0.5 line-clamp-2 text-[15px] leading-snug">{h.description}</div>
          </button>))}
      </div>
    </section>))}</div>;
}

function Home({ group, onOpen, rev }: { group: string; onOpen: (h: HW) => void; rev: number }) {
  const [items, setItems] = useState<HW[] | null>(null);
  useEffect(() => { api<HW[]>(`/homework?from=${addDays(0)}`).then(setItems).catch(() => setItems([])); }, [rev]);
  const week = items?.filter(h => h.due_date <= addDays(7)).length ?? 0;
  return <div>
    <h1 className="mt-1 text-3xl font-semibold tracking-tight">{group}</h1>
    <p className="mb-6 mt-1 text-muted">{items ? `На ближайшие 7 дней: ${week}` : 'Загрузка…'}</p>
    {items && <List items={items} onOpen={onOpen} />}
  </div>;
}

function All({ subjects, onOpen, rev }: { subjects: Subject[]; onOpen: (h: HW) => void; rev: number }) {
  const [q, setQ] = useState(''), [sub, setSub] = useState(0), [from, setFrom] = useState(addDays(0)), [items, setItems] = useState<HW[]>([]);
  useEffect(() => {
    const p = new URLSearchParams(); if (q) p.set('q', q); if (sub) p.set('subject', String(sub)); if (from) p.set('from', from);
    const t = setTimeout(() => api<HW[]>('/homework?' + p).then(setItems).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q, sub, from, rev]);
  return <div>
    <h1 className="mb-4 text-3xl font-semibold tracking-tight">Все задания</h1>
    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Поиск" className="mb-3 w-full rounded-xl border border-line bg-card px-4 py-2.5 outline-none focus:border-accent" />
    <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1">
      {[{ id: 0, name: 'Все' }, ...subjects].map(s => (
        <button key={s.id} onClick={() => setSub(s.id)} className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm ${sub === s.id ? 'border-accent bg-accent text-white' : 'border-line bg-card text-muted'}`}>{s.name}</button>))}
    </div>
    <label className="mb-6 flex items-center gap-2 text-sm text-muted">С даты
      <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="rounded-lg border border-line bg-card px-2 py-1 text-fg" />
      {from && <button onClick={() => setFrom('')} className="text-accent">Все даты</button>}</label>
    <List items={items} onOpen={onOpen} />
  </div>;
}

const field = 'w-full rounded-xl border border-line bg-card px-4 py-3 outline-none focus:border-accent';
function Form({ subjects, initial, onDone }: { subjects: Subject[]; initial?: HW; onDone: (h: HW) => void }) {
  const [sid, setSid] = useState<string>(initial ? String(initial.subject_id) : '');
  const [newName, setNewName] = useState(''), [date, setDate] = useState(initial?.due_date ?? addDays(1));
  const [desc, setDesc] = useState(initial?.description ?? ''), [teacher, setTeacher] = useState(initial?.teacher ?? '');
  const [link, setLink] = useState(initial?.link ?? ''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    const isNew = sid === '__new';
    if (!sid || (isNew && !newName.trim())) return setErr('Выберите предмет');
    if (!desc.trim()) return setErr('Опишите задание');
    if (link && !/^https?:\/\//i.test(link)) return setErr('Ссылка должна начинаться с http(s)://');
    setBusy(true); setErr(''); tg?.MainButton.showProgress?.();
    try {
      const body = JSON.stringify({ ...(isNew ? { subject_name: newName.trim() } : { subject_id: Number(sid) }), due_date: date, description: desc, teacher: teacher || null, link: link || '' });
      const hw = await api<HW>(initial ? `/homework/${initial.id}` : '/homework', { method: initial ? 'PUT' : 'POST', body });
      haptic('success'); onDone(hw);
    } catch (e: any) { setErr(e.message); haptic('error'); } finally { setBusy(false); tg?.MainButton.hideProgress?.(); }
  };
  useEffect(() => {
    if (!tg) return;
    tg.MainButton.setText(initial ? 'Сохранить' : 'Добавить задание'); tg.MainButton.show(); tg.MainButton.onClick(submit);
    return () => { tg.MainButton.offClick(submit); tg.MainButton.hide(); };
  });
  const paste = () => tg?.readTextFromClipboard?.((t: string | null) => t && setDesc(t));

  return <div className="fade space-y-3">
    <h1 className="mb-4 text-3xl font-semibold tracking-tight">{initial ? 'Редактирование' : 'Новое задание'}</h1>
    <select value={sid} onChange={e => setSid(e.target.value)} className={field}>
      <option value="">Предмет</option>{subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}<option value="__new">＋ Новый предмет…</option></select>
    {sid === '__new' && <input autoFocus value={newName} onChange={e => setNewName(e.target.value)} placeholder="Название предмета" maxLength={80} className={field} />}
    <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} />
    <div className="relative"><textarea value={desc} onChange={e => setDesc(e.target.value)} rows={6} maxLength={4000} placeholder="Что задали?" className={field + ' resize-none'} />
      <button type="button" onClick={paste} className="absolute bottom-3 right-3 text-sm text-accent">Вставить</button></div>
    <input value={teacher} onChange={e => setTeacher(e.target.value)} placeholder="Преподаватель (необязательно)" className={field} />
    <input value={link} onChange={e => setLink(e.target.value)} placeholder="Ссылка на материалы (необязательно)" inputMode="url" className={field} />
    {err && <p className="px-1 text-sm text-red-500">{err}</p>}
  </div>;
}

function Detail({ h, me, onEdit, onDeleted }: { h: HW; me: User; onEdit: () => void; onDeleted: () => void }) {
  const can = me.role === 'admin' || String(h.created_by) === String(me.id);
  const del = () => tg?.showConfirm('Удалить задание?', async (ok: boolean) => { if (ok) { await api(`/homework/${h.id}`, { method: 'DELETE' }); onDeleted(); } });
  return <div className="fade">
    <div className="text-sm font-medium text-accent">{h.subject_name}</div>
    <h1 className="mt-1 text-2xl font-semibold tracking-tight">{label(h.due_date)}</h1>
    <p className="mt-5 whitespace-pre-wrap text-[17px] leading-relaxed">{h.description}</p>
    {h.teacher && <p className="mt-5 text-sm text-muted">Преподаватель: {h.teacher}</p>}
    {h.link && <button onClick={() => tg?.openLink(h.link)} className="mt-3 block text-accent">Материалы ↗</button>}
    <p className="mt-6 text-xs text-muted">Добавил(а): {h.author}</p>
    {can && <div className="mt-8 flex gap-3">
      <button onClick={onEdit} className="flex-1 rounded-xl border border-line bg-card py-3">Изменить</button>
      <button onClick={del} className="flex-1 rounded-xl border border-line bg-card py-3 text-red-500">Удалить</button></div>}
  </div>;
}

function Profile({ me, bot }: { me: User; bot: string | null }) {
  const [users, setUsers] = useState<User[]>([]);
  const [code, setCode] = useState('');
  const load = useCallback(() => {
    if (me.role !== 'admin') return;
    api<User[]>('/users').then(setUsers).catch(() => {});
    api<{ code: string }>('/invite').then(r => setCode(r.code)).catch(() => {});
  }, [me]);
  const text = `Дневник ДЗ${bot ? ' — @' + bot : ''}. Код приглашения: ${code}`;
  const copy = () => navigator.clipboard?.writeText(text).then(() => tg?.showAlert?.('Скопировано'));
  const share = () => bot ? tg?.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent('https://t.me/' + bot)}&text=${encodeURIComponent('Код приглашения: ' + code)}`) : copy();
  const renew = () => api<{ code: string }>('/invite', { method: 'POST' }).then(r => setCode(r.code));
  useEffect(load, [load]);
  const patch = (id: string, b: object) => api(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(b) }).then(load);
  return <div className="fade">
    <h1 className="text-3xl font-semibold tracking-tight">{me.first_name} {me.last_name ?? ''}</h1>
    <p className="mt-1 text-muted">{me.username ? '@' + me.username + ' · ' : ''}{me.role === 'admin' ? 'Администратор' : 'Участник'}</p>
    {me.role === 'admin' && <div className="mt-6 rounded-2xl border border-line bg-card p-4">
      <div className="text-xs font-medium uppercase tracking-wider text-muted">Код приглашения</div>
      <div className="mt-1 text-2xl font-semibold tracking-widest">{code || '…'}</div>
      <div className="mt-3 flex gap-5 text-sm text-accent"><button onClick={share}>Поделиться</button><button onClick={copy}>Копировать</button><button onClick={renew}>Новый код</button></div></div>}
    {me.role === 'admin' && <>
      <h3 className="mb-2 mt-8 px-1 text-xs font-medium uppercase tracking-wider text-muted">Участники группы</h3>
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
        {users.map(u => <div key={u.id} className="flex items-center justify-between gap-2 px-4 py-3">
          <div className="min-w-0"><div className="truncate">{u.first_name}</div><div className="text-xs text-muted">{u.role === 'admin' ? 'админ' : 'участник'}{u.is_active ? '' : ' · не одобрен'}</div></div>
          {String(u.id) !== String(me.id) && <div className="flex shrink-0 gap-3 text-sm text-accent">
            <button onClick={() => patch(u.id, { is_active: !u.is_active })}>{u.is_active ? 'Закрыть' : 'Одобрить'}</button>
            <button onClick={() => patch(u.id, { role: u.role === 'admin' ? 'user' : 'admin' })}>{u.role === 'admin' ? 'Снять админа' : 'Сделать админом'}</button></div>}
        </div>)}</div></>}
  </div>;
}

function Cal({ onOpen, rev }: { onOpen: (h: HW) => void; rev: number }) {
  const [m, setM] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [sel, setSel] = useState(iso(new Date())), [items, setItems] = useState<HW[]>([]);
  useEffect(() => {
    const last = new Date(m.getFullYear(), m.getMonth() + 1, 0);
    api<HW[]>(`/homework?from=${iso(m)}&to=${iso(last)}`).then(setItems).catch(() => {});
  }, [m, rev]);
  const off = (m.getDay() + 6) % 7, days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(off).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const key = (d: number) => iso(new Date(m.getFullYear(), m.getMonth(), d));
  const shift = (n: number) => setM(new Date(m.getFullYear(), m.getMonth() + n, 1));
  const todayKey = iso(new Date());
  return <div className="fade">
    <div className="mb-4 flex items-center justify-between">
      <h1 className="text-3xl font-semibold tracking-tight first-letter:uppercase">{m.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(' г.', '')}</h1>
      <div className="flex text-2xl text-accent"><button onClick={() => shift(-1)} className="px-3">‹</button><button onClick={() => shift(1)} className="px-3">›</button></div></div>
    <div className="grid grid-cols-7 text-center text-xs text-muted">{['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(d => <div key={d} className="py-2">{d}</div>)}</div>
    <div className="grid grid-cols-7 gap-y-1">{cells.map((d, i) => d === null ? <div key={i} /> : (
      <button key={i} onClick={() => setSel(key(d))} className={`mx-auto flex h-11 w-11 flex-col items-center justify-center rounded-full text-[15px] ${key(d) === sel ? 'bg-accent text-white' : key(d) === todayKey ? 'font-semibold text-accent' : ''}`}>
        {d}<span className={`mt-0.5 h-1 w-1 rounded-full ${items.some(h => h.due_date === key(d)) ? (key(d) === sel ? 'bg-white' : 'bg-accent') : 'bg-transparent'}`} /></button>))}</div>
    <div className="mt-6"><List items={items.filter(h => h.due_date === sel)} onOpen={onOpen} /></div>
  </div>;
}

function Join({ onDone }: { onDone: (u: User) => void }) {
  const [code, setCode] = useState(''), [err, setErr] = useState('');
  const go = async () => {
    try { const r = await api<{ user: User }>('/join', { method: 'POST', body: JSON.stringify({ code }) }); haptic('success'); onDone(r.user); }
    catch (e: any) { setErr(e.message); haptic('error'); }
  };
  return <div className="fade pt-24 text-center">
    <h1 className="text-2xl font-semibold tracking-tight">Вход в группу</h1>
    <p className="mb-6 mt-2 text-muted">Введите код приглашения от администратора</p>
    <input value={code} onChange={e => setCode(e.target.value)} placeholder="КОД" autoCapitalize="characters" className={field + ' text-center uppercase tracking-widest'} />
    {err && <p className="mt-3 text-sm text-red-500">{err}</p>}
    <button onClick={go} className="mt-4 w-full rounded-xl bg-accent py-3 text-white">Войти</button>
  </div>;
}

export default function App() {
  const [me, setMe] = useState<{ user: User; group: string; bot: string | null } | null>(null), [fatal, setFatal] = useState('');
  const [subjects, setSubjects] = useState<Subject[]>([]), [tab, setTab] = useState<Tab>('home');
  const [open, setOpen] = useState<HW | null>(null), [edit, setEdit] = useState(false), [rev, setRev] = useState(0);

  useEffect(() => {
    tg?.ready(); tg?.expand();
    const theme = () => (document.documentElement.dataset.theme = tg?.colorScheme === 'dark' ? 'dark' : 'light');
    theme(); tg?.onEvent?.('themeChanged', theme);
    if (!tg?.initData) return setFatal('Откройте приложение через Telegram-бота');
    api('/me').then(setMe).catch(e => setFatal(e.message));
  }, []);
  useEffect(() => { if (me) api<Subject[]>('/subjects').then(setSubjects).catch(() => {}); }, [me, rev]);

  const back = useCallback(() => { if (edit) setEdit(false); else setOpen(null); }, [edit]);
  useEffect(() => {
    const bb = tg?.BackButton; if (!bb) return;
    open || edit ? bb.show() : bb.hide(); bb.onClick(back); return () => bb.offClick(back);
  }, [open, edit, back]);

  if (fatal) return <p className="p-8 pt-24 text-center text-muted">{fatal}</p>;
  if (!me) return <p className="p-8 pt-24 text-center text-muted">Загрузка…</p>;
  if (!me.user.is_active) return <div className="mx-auto max-w-xl px-4"><Join onDone={u => setMe({ ...me, user: u })} /></div>;
  const done = () => { setRev(r => r + 1); setOpen(null); setEdit(false); setTab('home'); };
  const go = (t: Tab) => { setOpen(null); setEdit(false); setTab(t); };

  return <div className="mx-auto min-h-screen max-w-xl px-4 pb-32 pt-6">
    {open && edit ? <Form subjects={subjects} initial={open} onDone={done} />
      : open ? <Detail h={open} me={me.user} onEdit={() => setEdit(true)} onDeleted={done} />
      : tab === 'home' ? <Home group={me.group} onOpen={setOpen} rev={rev} />
      : tab === 'cal' ? <Cal onOpen={setOpen} rev={rev} />
      : tab === 'all' ? <All subjects={subjects} onOpen={setOpen} rev={rev} />
      : tab === 'add' ? <Form key={rev} subjects={subjects} onDone={done} />
      : <Profile me={me.user} bot={me.bot} />}
    <nav className="fixed inset-x-0 bottom-0 border-t border-line bg-bg/85 backdrop-blur-xl" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="mx-auto grid max-w-xl grid-cols-5 items-center py-2">
        {([['home', 'Главная'], ['cal', 'Календарь'], ['add', '＋'], ['all', 'Все'], ['me', 'Профиль']] as [Tab, string][]).map(([t, l]) => (
          <button key={t} onClick={() => go(t)} className={t === 'add' ? 'mx-auto rounded-full bg-accent px-6 py-1.5 text-xl text-white' : `px-1 py-2 text-xs ${tab === t && !open ? 'font-semibold text-fg' : 'text-muted'}`}>{l}</button>))}
      </div></nav>
  </div>;
}
