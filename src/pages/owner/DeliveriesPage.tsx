import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, FileText, Sparkles, Trash2, X } from 'lucide-react';
import { useCompanyContext } from '@/hooks/useCompanyContext';
import { useJobSites } from '@/hooks/useJobSites';
import { compressImage } from '@/lib/imageCompression';
import { errorMessage } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import {
  STATUS, deliveryFileUrl, effectiveStatus, missingCount, useAddDelivery, useDeleteDelivery, useDeliveries,
  useDeliveriesAllowed, useDeliveryScan, useReceiveDelivery, useUpdateDelivery, type DeliveryFull, type DeliveryInput,
} from '@/hooks/useDeliveries';
import type { DeliveryStatus } from '@/lib/database.types';

const money = (n: number | null | undefined) => (n == null ? '' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`);
const addDays = (k: string, n: number) => { const d = new Date(`${k}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const fmtDay = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
async function openFile(path: string) { const w = window.open('', '_blank'); const u = await deliveryFileUrl(path); if (u && w) w.location.href = u; else w?.close(); }

export function DeliveriesPage() {
  const { timezone } = useCompanyContext();
  const allowed = useDeliveriesAllowed();
  const q = useDeliveries();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState<null | 'scan' | 'amazon'>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2600); return () => clearTimeout(t); }, [toast]);

  const today = new Date().toLocaleDateString('en-CA', { timeZone: timezone });
  const tomorrow = addDays(today, 1);
  const week = addDays(today, 7);
  const list = q.data ?? [];
  const st = (d: DeliveryFull) => effectiveStatus(d, today);
  const open = list.filter((d) => st(d) !== 'received' && st(d) !== 'partial');
  const groups: [string, DeliveryFull[]][] = [
    ['Late', open.filter((d) => st(d) === 'late')],
    ['Today', open.filter((d) => st(d) !== 'late' && d.delivery_date === today)],
    ['Tomorrow', open.filter((d) => d.delivery_date === tomorrow)],
    ['This week', open.filter((d) => d.delivery_date && d.delivery_date > tomorrow && d.delivery_date <= week)],
    ['Later', open.filter((d) => d.delivery_date && d.delivery_date > week)],
    ['No date yet', open.filter((d) => !d.delivery_date)],
    ['Received, something missing', list.filter((d) => st(d) === 'partial')],
    ['Received', list.filter((d) => st(d) === 'received').sort((a, b) => (b.received_at ?? '').localeCompare(a.received_at ?? '')).slice(0, 10)],
  ];
  const nToday = groups[1]![1].length;
  const nBad = groups[0]![1].length + groups[6]![1].length;
  const nWeek = open.filter((d) => d.delivery_date && d.delivery_date >= today && d.delivery_date <= week).length;
  const cur = list.find((d) => d.id === openId) ?? null;

  if (allowed.data === false) {
    return (
      <div className="rounded-2xl bg-white p-8 text-center">
        <h1 className="text-lg font-semibold">Deliveries are in Business</h1>
        <p className="mt-1 text-sm text-ink-muted">Track supplier orders coming to your job sites and garage, with AI that reads the order.</p>
        <Link to="/app/settings" className="mt-4 inline-block rounded-xl bg-volt-500 px-4 py-2 text-sm font-bold text-navy-900">Upgrade in Settings</Link>
      </div>
    );
  }

  return (
    <div className="-mx-4 -mt-5 min-h-full bg-[#f6f7fb] px-4 pb-32 pt-5 lg:mx-0 lg:mt-0 lg:rounded-2xl lg:p-6">
      <h1 className="text-[26px] font-extrabold tracking-tight text-ink">Deliveries</h1>
      <div className="mt-3.5 grid grid-cols-3 gap-2">
        <StatBox n={nToday} l="today" />
        <StatBox n={nBad} l="late or missing" red={nBad > 0} />
        <StatBox n={nWeek} l="this week" />
      </div>

      {q.isLoading ? <div className="mt-4 h-28 animate-pulse rounded-[20px] bg-white" /> : !list.length ? (
        <div className="mt-10 text-center">
          <p className="text-base font-semibold text-ink">No deliveries yet</p>
          <p className="mt-1 text-sm text-ink-muted">Scan an order confirmation, or paste an Amazon tracking link.</p>
        </div>
      ) : groups.filter(([, l]) => l.length).map(([title, l]) => (
        <section key={title}>
          <p className="mx-1 mb-2 mt-5 text-[13px] font-bold text-ink-muted">{title}</p>
          <div className="grid gap-2 lg:grid-cols-2">
            {l.map((d) => {
              const s = STATUS[st(d)]; const miss = missingCount(d);
              return (
                <button key={d.id} type="button" onClick={() => setOpenId(d.id)} className="rounded-[20px] bg-white px-4 py-3.5 text-left">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-base font-bold text-ink">{d.supplier}</p>
                      <p className="truncate text-[13px] text-ink-muted">{[d.po_number, d.site?.name ?? 'Garage'].filter(Boolean).join(' · ')}</p>
                    </div>
                    <span className={cn('shrink-0 rounded-lg px-2 py-1 text-[11px] font-extrabold', s.cls)}>{s.label}</span>
                  </div>
                  <div className="mt-2.5 flex justify-between gap-3 border-t border-[#f0f2f6] pt-2.5 text-[13px]">
                    <span className="truncate">{d.delivery_date ? (d.delivery_date === today ? 'Today' : d.delivery_date === tomorrow ? 'Tomorrow' : fmtDay(d.delivery_date)) : 'No date'}{d.time_window ? ` · ${d.time_window}` : ''}{d.tracking_url ? <b className="text-blue-700"> · Track</b> : null}</span>
                    <span className="shrink-0">{miss > 0 && <b className="text-amber-700">{miss} missing · </b>}{d.items.length} items{d.total != null ? ` · ${money(d.total)}` : ''}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ))}

      <div className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-4 right-4 z-20 flex gap-2 lg:static lg:mt-6">
        <button type="button" onClick={() => setAdding('scan')} className="h-14 flex-1 rounded-[18px] bg-volt-500 text-base font-bold text-navy-900 shadow-[0_10px_24px_rgba(15,31,58,0.2)] lg:flex-none lg:px-6">Scan an order</button>
        <button type="button" onClick={() => setAdding('amazon')} className="h-14 shrink-0 rounded-[18px] bg-navy-900 px-5 text-base font-bold text-white shadow-[0_10px_24px_rgba(15,31,58,0.2)]">Amazon</button>
      </div>

      {toast && <div className="fixed bottom-[calc(150px+env(safe-area-inset-bottom))] left-4 right-4 z-40 rounded-[14px] bg-navy-900 px-3.5 py-3 text-sm text-white lg:left-auto lg:right-8 lg:w-80">{toast}</div>}
      {cur && <DetailSheet d={cur} status={st(cur)} onClose={() => setOpenId(null)} onToast={setToast} />}
      {adding && <AddSheet mode={adding} onClose={() => setAdding(null)} onDone={() => { setAdding(null); setToast('Delivery added'); }} />}
    </div>
  );
}

function StatBox({ n, l, red }: { n: number; l: string; red?: boolean }) {
  return <div className="rounded-[18px] bg-white p-3"><b className={cn('block text-2xl font-extrabold', red && 'text-red-700')}>{n}</b><span className="text-xs text-ink-muted">{l}</span></div>;
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-ink/40" onClick={onClose} />
      <div className="relative max-h-[92vh] w-full overflow-y-auto rounded-t-[28px] bg-[#f6f7fb] px-[18px] pt-3 sm:max-w-lg sm:rounded-[28px]" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
        <div className="mx-auto mb-3 h-[5px] w-10 rounded-full bg-[#c9cfdb] sm:hidden" />
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-[21px] font-extrabold leading-tight text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-ink-muted"><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

const inputCls = 'h-11 w-full rounded-xl border border-[#e5e7eb] bg-white px-3 text-[15px]';

function DetailSheet({ d, status, onClose, onToast }: { d: DeliveryFull; status: DeliveryStatus; onClose: () => void; onToast: (t: string) => void }) {
  const upd = useUpdateDelivery();
  const del = useDeleteDelivery();
  const [receiving, setReceiving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (receiving) return <ReceiveSheet d={d} onClose={() => setReceiving(false)} onDone={(short) => { setReceiving(false); onClose(); onToast(short ? 'Saved — marked “Part missing”' : 'All received'); }} />;
  const s = STATUS[status];
  return (
    <Sheet title={d.supplier} onClose={onClose}>
      <p className="text-sm text-ink-muted">{[d.po_number, d.site?.name ?? 'Garage'].filter(Boolean).join(' · ')}</p>
      <div className="mt-2 flex items-center justify-between gap-3">
        <b className="text-sm text-ink">{d.delivery_date ? fmtDay(d.delivery_date) : 'No date'}{d.time_window ? ` · ${d.time_window}` : ''}</b>
        <span className={cn('rounded-lg px-2 py-1 text-[11px] font-extrabold', s.cls)}>{s.label}</span>
      </div>
      <div className="mt-3 rounded-[18px] bg-white px-3.5 py-1">
        {d.items.map((i, k) => (
          <div key={i.id} className={cn('flex items-center justify-between gap-3 py-2.5 text-sm', k > 0 && 'border-t border-[#f0f2f6]')}>
            <span className="min-w-0">{i.name}{i.unit_price != null && <span className="block text-xs text-ink-muted">{money(i.unit_price)} each</span>}</span>
            <span className="shrink-0 text-right"><b>{i.qty_received == null ? Number(i.qty_ordered) : `${Number(i.qty_received)} of ${Number(i.qty_ordered)}`}</b>
              {i.qty_received != null && Number(i.qty_received) < Number(i.qty_ordered) && <span className="block text-xs font-bold text-amber-700">{Number(i.qty_ordered) - Number(i.qty_received)} missing</span>}</span>
          </div>
        ))}
        {!d.items.length && <p className="py-3 text-sm text-ink-muted">No items listed.</p>}
        {d.total != null && <div className="flex justify-between border-t border-[#f0f2f6] py-2.5 text-sm font-bold"><span>Total</span><span>{money(d.total)}</span></div>}
      </div>
      {d.tracking_url && <a href={d.tracking_url} target="_blank" rel="noreferrer" className="mt-2.5 grid h-12 place-items-center rounded-2xl bg-navy-900 text-[15px] font-bold text-white">Track{/amazon\./i.test(d.tracking_url) ? ' on Amazon' : ' the package'}</a>}
      <div className="mt-2 flex gap-2">
        {d.doc_path && <button type="button" onClick={() => void openFile(d.doc_path!)} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white text-sm font-semibold text-navy-900"><FileText className="h-4 w-4" /> Order document</button>}
        {d.photo_path && <button type="button" onClick={() => void openFile(d.photo_path!)} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white text-sm font-semibold text-navy-900"><Camera className="h-4 w-4" /> Arrival photo</button>}
      </div>
      {status !== 'received' && (
        <>
          <label className="mt-3 block text-[13px] text-ink-muted">Status</label>
          <select value={status} onChange={(e) => upd.mutate({ id: d.id, patch: { status: e.target.value as DeliveryStatus } }, { onError: (er) => setError(errorMessage(er)) })} className={cn(inputCls, 'mt-1.5 h-12')}>
            {(Object.keys(STATUS) as DeliveryStatus[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
          </select>
          <button type="button" onClick={() => setReceiving(true)} className="mt-3 h-[52px] w-full rounded-2xl bg-volt-500 text-base font-bold text-navy-900">{status === 'partial' ? 'The rest arrived' : 'Mark received'}</button>
        </>
      )}
      {error && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <button type="button" onClick={() => { if (window.confirm('Delete this delivery?')) del.mutate(d, { onSuccess: onClose, onError: (er) => setError(errorMessage(er)) }); }} className="mt-2 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl text-sm font-semibold text-red-700"><Trash2 className="h-4 w-4" /> Delete</button>
    </Sheet>
  );
}

function ReceiveSheet({ d, onClose, onDone }: { d: DeliveryFull; onClose: () => void; onDone: (short: boolean) => void }) {
  const rec = useReceiveDelivery();
  const [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(d.items.map((i) => [i.id, String(Number(i.qty_ordered))])));
  const [photo, setPhoto] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    setError(null);
    rec.mutate({ d, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v) || 0])), photo }, { onSuccess: (short) => onDone(!!short), onError: (e) => setError(errorMessage(e)) });
  };
  return (
    <Sheet title={`Received — ${d.supplier}`} onClose={onClose}>
      <p className="text-sm text-ink-muted">Count what came. Change a number if something is missing.</p>
      <label className="mt-3 flex h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-[#c9cfdb] bg-white text-sm text-ink-muted">
        <Camera className="h-5 w-5" /> {photo ? photo.name : 'Photo of the delivery (optional)'}
        <input type="file" accept="image/*" capture="environment" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await compressImage(f).catch(() => f)); }} />
      </label>
      <div className="mt-3 rounded-[18px] bg-white px-3.5 py-1">
        {d.items.map((i, k) => (
          <div key={i.id} className={cn('flex items-center justify-between gap-3 py-2.5 text-sm', k > 0 && 'border-t border-[#f0f2f6]')}>
            <span className="min-w-0">{i.name}<span className="block text-xs text-ink-muted">ordered {Number(i.qty_ordered)}</span></span>
            <input value={counts[i.id] ?? ''} onChange={(e) => setCounts({ ...counts, [i.id]: e.target.value })} inputMode="decimal" aria-label={`${i.name} received`} className="h-10 w-16 rounded-lg border border-[#e5e7eb] text-center font-bold" />
          </div>
        ))}
      </div>
      {error && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <button type="button" onClick={save} disabled={rec.isPending} className="mt-4 h-[52px] w-full rounded-2xl bg-volt-500 text-base font-bold text-navy-900 disabled:opacity-60">{rec.isPending ? 'Saving…' : 'Save'}</button>
    </Sheet>
  );
}

function AddSheet({ mode, onClose, onDone }: { mode: 'scan' | 'amazon'; onClose: () => void; onDone: () => void }) {
  const sites = useJobSites();
  const scan = useDeliveryScan();
  const add = useAddDelivery();
  const [files, setFiles] = useState<File[]>([]);
  const [f, setF] = useState({ supplier: mode === 'amazon' ? 'Amazon' : '', po: '', to: '', date: '', window: '', status: 'ordered' as DeliveryStatus, total: '', link: '' });
  const [items, setItems] = useState<{ k: number; name: string; qty: string; price: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const active = (sites.data ?? []).filter((s) => s.status !== 'completed' && s.status !== 'archived');

  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    const arr = await Promise.all([...list].slice(0, 3).map((x) => (x.type.startsWith('image/') ? compressImage(x).catch(() => x) : Promise.resolve(x))));
    setFiles(arr); setError(null);
    scan.mutate(arr, {
      onSuccess: (o) => {
        setF((p) => ({
          ...p,
          supplier: o.supplier || p.supplier, po: o.po_number || p.po,
          date: o.delivery_date && /^\d{4}-\d{2}-\d{2}/.test(o.delivery_date) ? o.delivery_date.slice(0, 10) : p.date,
          window: o.time_window || p.window, total: o.total != null ? String(o.total) : p.total, link: o.tracking_url || p.link,
          status: o.status === 'way' || o.status === 'received' ? (o.status as DeliveryStatus) : p.status,
        }));
        if (o.items?.length) setItems(o.items.filter((i) => i.name).map((i, k) => ({ k: Date.now() + k, name: String(i.name), qty: String(i.qty ?? 1), price: i.unit_price != null ? String(i.unit_price) : '' })));
      },
      onError: (e) => setError(errorMessage(e)),
    });
  };
  const save = () => {
    if (!f.supplier.trim()) { setError('Write the supplier.'); return; }
    if (mode === 'amazon' && f.link && !/^https?:\/\//i.test(f.link)) { setError('The tracking link should start with https://'); return; }
    setError(null);
    const input: DeliveryInput = {
      supplier: f.supplier.trim(), po_number: f.po.trim() || null, job_site_id: f.to || null, delivery_date: f.date || null, time_window: f.window.trim() || null,
      status: f.status, total: f.total.trim() ? Number(f.total.replace(/[$,]/g, '')) || null : null, tracking_url: f.link.trim() || null, notes: null,
      items: items.filter((i) => i.name.trim()).map((i) => ({ name: i.name.trim(), qty_ordered: Number(i.qty) || 1, unit_price: i.price.trim() ? Number(i.price.replace(/[$,]/g, '')) || null : null })),
    };
    add.mutate({ input, doc: files[0] ?? null }, { onSuccess: onDone, onError: (e) => setError(errorMessage(e)) });
  };

  return (
    <Sheet title={mode === 'amazon' ? 'Amazon order' : 'Scan an order'} onClose={onClose}>
      {mode === 'amazon' && (
        <>
          <label className="mt-2 block text-[13px] text-ink-muted">Tracking link (from “Track package”)</label>
          <input value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} placeholder="https://www.amazon.com/…" className={cn(inputCls, 'mt-1.5')} />
        </>
      )}
      <label className="mt-3 flex h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-[#c9cfdb] bg-white px-3 text-center text-sm text-ink-muted">
        <Sparkles className="h-5 w-5 text-volt-600" />
        {files.length ? files.map((x) => x.name).join(', ') : mode === 'amazon' ? 'Screenshot of the Amazon order page — AI reads it' : 'Order confirmation PDF, photo or screenshot — AI reads it'}
        <input type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={(e) => void pick(e.target.files)} />
      </label>
      {scan.isPending && <p className="mt-2 rounded-xl bg-blue-50 px-3 py-2 text-sm text-blue-800">AI is reading it…</p>}
      {scan.isSuccess && <p className="mt-2 rounded-xl bg-blue-50 px-3 py-2 text-sm text-blue-800">AI filled what it found. Check it before saving.</p>}

      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <Fld label="Supplier"><input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} placeholder="Platt Electric" className={inputCls} /></Fld>
        <Fld label="PO / order #"><input value={f.po} onChange={(e) => setF({ ...f, po: e.target.value })} className={inputCls} /></Fld>
        <Fld label="Delivery date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} className={inputCls} /></Fld>
        <Fld label="Time"><input value={f.window} onChange={(e) => setF({ ...f, window: e.target.value })} placeholder="7–9 AM" className={inputCls} /></Fld>
      </div>
      <Fld label="Deliver to" className="mt-2.5">
        <select value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className={inputCls}>
          <option value="">Garage / shop</option>
          {active.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Fld>
      <div className="mt-2.5 grid grid-cols-2 gap-2.5">
        <Fld label="Status"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as DeliveryStatus })} className={inputCls}>{(['ordered', 'way', 'received'] as DeliveryStatus[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}</select></Fld>
        <Fld label="Total ($)"><input value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} inputMode="decimal" className={inputCls} /></Fld>
      </div>
      {mode === 'scan' && <Fld label="Tracking link (optional)" className="mt-2.5"><input value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} placeholder="https://…" className={inputCls} /></Fld>}

      <p className="mb-1.5 mt-3 text-[13px] font-bold text-ink-muted">Items</p>
      <div className="space-y-2">
        {items.map((i) => (
          <div key={i.k} className="flex gap-2">
            <input value={i.name} onChange={(e) => setItems(items.map((x) => (x.k === i.k ? { ...x, name: e.target.value } : x)))} placeholder="Item" aria-label="Item" className={cn(inputCls, 'min-w-0 flex-1')} />
            <input value={i.qty} onChange={(e) => setItems(items.map((x) => (x.k === i.k ? { ...x, qty: e.target.value } : x)))} inputMode="decimal" aria-label="Quantity" className={cn(inputCls, 'w-16 text-center')} />
            <button type="button" onClick={() => setItems(items.filter((x) => x.k !== i.k))} aria-label="Remove" className="grid h-11 w-9 place-items-center text-ink-subtle"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => setItems([...items, { k: Date.now(), name: '', qty: '1', price: '' }])} className="mt-2 text-sm font-semibold text-blue-700">+ Add an item</button>

      {error && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <button type="button" onClick={save} disabled={add.isPending || scan.isPending} className="mt-4 h-[52px] w-full rounded-2xl bg-volt-500 text-base font-bold text-navy-900 disabled:opacity-60">{add.isPending ? 'Saving…' : 'Add delivery'}</button>
      {mode === 'amazon' && <p className="mt-2 text-center text-xs text-ink-muted">The app can't check Amazon by itself: tap “Track on Amazon”, then change the status.</p>}
    </Sheet>
  );
}

function Fld({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return <label className={cn('block', className)}><span className="mb-1 block text-xs text-ink-muted">{label}</span>{children}</label>;
}
