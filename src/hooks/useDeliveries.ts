import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useCompanyContext } from './useCompanyContext';
import { useDeliveriesEnabled } from './useCompany';
import { toBase64 } from './useVehicles';
import type { Delivery, DeliveryItem, DeliveryStatus } from '@/lib/database.types';

const BUCKET = 'deliveries';
export type DeliveryFull = Delivery & { items: DeliveryItem[]; site: { id: string; name: string } | null };

export const STATUS: Record<DeliveryStatus, { label: string; cls: string }> = {
  ordered: { label: 'Ordered', cls: 'bg-[#f3f4f6] text-[#374151]' },
  way: { label: 'On the way', cls: 'bg-blue-50 text-blue-700' },
  received: { label: 'Received', cls: 'bg-emerald-50 text-emerald-700' },
  late: { label: 'Late', cls: 'bg-red-50 text-red-700' },
  partial: { label: 'Part missing', cls: 'bg-amber-50 text-amber-700' },
};

/** Late = the date has passed and it is not received (even before the daily job marks it). */
export function effectiveStatus(d: Delivery, today: string): DeliveryStatus {
  if ((d.status === 'ordered' || d.status === 'way') && d.delivery_date && d.delivery_date < today) return 'late';
  return d.status;
}
export const missingCount = (d: DeliveryFull) => d.items.filter((i) => i.qty_received != null && Number(i.qty_received) < Number(i.qty_ordered)).length;

export function useDeliveries() {
  const { companyId } = useCompanyContext();
  const enabled = useDeliveriesEnabled();
  return useQuery({
    queryKey: ['deliveries', companyId],
    enabled,
    queryFn: async (): Promise<DeliveryFull[]> => {
      const { data, error } = await supabase.from('deliveries')
        .select('*, items:delivery_items(*), site:job_sites(id, name)')
        .eq('company_id', companyId).order('delivery_date', { ascending: true, nullsFirst: false }).limit(500);
      if (error) throw error;
      return ((data ?? []) as DeliveryFull[]).map((d) => ({ ...d, items: [...d.items].sort((a, b) => a.sort - b.sort) }));
    },
  });
}

export async function deliveryFileUrl(path: string) {
  const { data } = await supabase.storage.from(BUCKET).createSignedUrl(path, 600);
  return data?.signedUrl ?? null;
}
async function upload(companyId: string, file: File, label: string) {
  const ext = file.type === 'application/pdf' ? 'pdf' : 'jpg';
  const path = `${companyId}/${Date.now()}-${label}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'image/jpeg' });
  if (error) throw new Error(`The file could not be stored (${error.message})`);
  return path;
}

const inv = (qc: ReturnType<typeof useQueryClient>) => void qc.invalidateQueries({ queryKey: ['deliveries'] });

export interface DeliveryInput {
  supplier: string; po_number: string | null; job_site_id: string | null; delivery_date: string | null; time_window: string | null;
  status: DeliveryStatus; total: number | null; tracking_url: string | null; notes: string | null;
  items: { name: string; qty_ordered: number; unit_price: number | null }[];
}

export function useAddDelivery() {
  const { companyId, userId } = useCompanyContext();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ input, doc }: { input: DeliveryInput; doc: File | null }) => {
      const doc_path = doc ? await upload(companyId, doc, 'order') : null;
      const { items, ...rest } = input;
      const { data, error } = await supabase.from('deliveries').insert({ ...rest, doc_path, company_id: companyId, created_by: userId } as never).select('id').single();
      if (error) throw error;
      const id = (data as { id: string }).id;
      if (items.length) {
        const { error: e2 } = await supabase.from('delivery_items').insert(items.map((i, k) => ({ ...i, delivery_id: id, company_id: companyId, sort: k })) as never);
        if (e2) throw e2;
      }
    },
    onSuccess: () => inv(qc),
  });
}

export function useUpdateDelivery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Delivery> }) => {
      const { error } = await supabase.from('deliveries').update(patch as never).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => inv(qc),
  });
}

/** Count what came. Anything short → "Part missing", else "Received". */
export function useReceiveDelivery() {
  const { companyId } = useCompanyContext();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ d, counts, photo }: { d: DeliveryFull; counts: Record<string, number>; photo: File | null }) => {
      for (const i of d.items) {
        const v = Math.max(0, Math.min(Number(i.qty_ordered), counts[i.id] ?? Number(i.qty_ordered)));
        const { error } = await supabase.from('delivery_items').update({ qty_received: v } as never).eq('id', i.id);
        if (error) throw error;
      }
      const short = d.items.some((i) => (counts[i.id] ?? Number(i.qty_ordered)) < Number(i.qty_ordered));
      const photo_path = photo ? await upload(companyId, photo, 'arrived') : d.photo_path;
      const { error } = await supabase.from('deliveries').update({ status: short ? 'partial' : 'received', received_at: new Date().toISOString(), photo_path } as never).eq('id', d.id);
      if (error) throw error;
      return short;
    },
    onSuccess: () => inv(qc),
  });
}

export function useDeleteDelivery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (d: DeliveryFull) => {
      const paths = [d.doc_path, d.photo_path].filter(Boolean) as string[];
      if (paths.length) await supabase.storage.from(BUCKET).remove(paths);
      const { error } = await supabase.from('deliveries').delete().eq('id', d.id);
      if (error) throw error;
    },
    onSuccess: () => inv(qc),
  });
}

export interface ScannedOrder {
  supplier?: string | null; po_number?: string | null; delivery_date?: string | null; time_window?: string | null;
  status?: string | null; items?: { name?: string; qty?: number; unit_price?: number }[] | null; total?: number | null; tracking_url?: string | null;
}

export function useDeliveryScan() {
  const { companyId } = useCompanyContext();
  return useMutation({
    mutationFn: async (files: File[]): Promise<ScannedOrder> => {
      const payload = await Promise.all(files.map(async (f) => ({ data: await toBase64(f), mime: f.type || 'image/jpeg' })));
      const { data, error } = await supabase.functions.invoke('plan-ai', { body: { action: 'delivery_scan', company_id: companyId, files: payload } });
      if (error) {
        const ctx = (error as { context?: Response }).context;
        const j = ctx ? await ctx.json().catch(() => null) : null;
        throw new Error(j?.error || error.message);
      }
      if (data?.error) throw new Error(data.error);
      return (data.order ?? {}) as ScannedOrder;
    },
  });
}

/** Deliveries are in the Business package. No billing row yet (trial) = allowed. */
export function useDeliveriesAllowed() {
  const { companyId } = useCompanyContext();
  return useQuery({
    queryKey: ['billing-plan-deliveries', companyId],
    queryFn: async (): Promise<boolean> => {
      const { data } = await supabase.from('company_billing').select('plan').eq('company_id', companyId).maybeSingle();
      const plan = (data as { plan?: string } | null)?.plan;
      return !plan || plan === 'business';
    },
  });
}
