import { ewayUnit, isGspError, validateEwayPayload, EWAY_THRESHOLD_PAISE, VEHICLE_NUMBER, type EwayCancelReason, type EwayExtendReason, type EwayPayload, type EwayVehicleReason, type EwayProblem, type GspClient } from '@kora/adapters';
import { STATE_NAMES } from '@kora/tax';
import type { Sql } from '@kora/db';
import { getDocumentTx } from './documents.js';
import { inTenant, type TenantSession } from './tenancy.js';
import { str, ValidationError } from './validation.js';

type Row = Record<string, any>;

/** Where the goods are going and how. The distance is the one on the portal's own calculator, in whole kilometres. */
export interface Transport {
  mode?: '1' | '2' | '3' | '4';            // road, rail, air, ship
  distanceKm: number | string;
  vehicleNo?: string | null;
  transporterId?: string | null;           // the transporter's GSTIN, when a transporter adds the vehicle later
  transporterName?: string | null;
  transDocNo?: string | null;              // lorry receipt, railway receipt, airway bill or bill of lading
  transDocDate?: string | null;            // YYYY-MM-DD
}

const DOC_TYPES: Record<string, { code: EwayPayload['docType']; sub: number }> = {
  tax_invoice: { code: 'INV', sub: 1 }, bill_of_supply: { code: 'BIL', sub: 1 }, delivery_challan: { code: 'CHL', sub: 8 },
};
const rupees = (p: unknown) => { const n = BigInt(String(p ?? 0)); const a = n < 0n ? -n : n; return Number(`${n < 0n ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`); };
const ddmmyyyy = (d: string) => { const [y, m, day] = d.slice(0, 10).split('-'); return `${day}/${m}/${y}`; };
const isGoods = (l: Row) => !String(l.hsn_sac ?? '').startsWith('99');

/** Whether the document needs an e-way bill, and what to tell the person. Goods worth more than Rs 50,000 in one consignment do. */
export function ewayAdvice(doc: Row, lines: Row[]): { applies: boolean; supported: boolean; message: string } {
  if (!DOC_TYPES[doc.doc_type as string]) return { applies: false, supported: false, message: 'An e-way bill is made for a tax invoice, a bill of supply or a delivery challan.' };
  const goods = lines.filter(isGoods);
  if (goods.length === 0) return { applies: false, supported: true, message: 'Services do not need an e-way bill.' };
  const value = goods.reduce((a, l) => a + BigInt(l.line_total_paise as string), 0n);
  return value > EWAY_THRESHOLD_PAISE
    ? { applies: true, supported: true, message: 'These goods are worth more than Rs 50,000, so an e-way bill is needed before they move. Some states set a lower limit for movement inside the state.' }
    : { applies: false, supported: true, message: 'These goods are worth Rs 50,000 or less, so an e-way bill is not required, unless your state asks for one. You can still make one.' };
}

/** The portal's JSON for this document and journey, and every problem that would stop it. Reads only what Kora already stored. */
export function buildEwayPayload(i: { doc: Row; lines: Row[]; supplier: Row; recipient: Row | null; transport: Transport }): { payload: EwayPayload | null; problems: EwayProblem[] } {
  const { doc: d, supplier: s, recipient: r, transport: tr } = i;
  const t = DOC_TYPES[d.doc_type as string];
  if (!t) return { payload: null, problems: [{ code: '300', message: 'An e-way bill is made for a tax invoice, a bill of supply or a delivery challan.' }] };
  const goods = i.lines.filter(isGoods);
  if (goods.length === 0) return { payload: null, problems: [{ code: '301', message: 'Every line is a service, and services do not need an e-way bill.' }] };
  const sa = (s.address ?? {}) as Row;
  const ba = (r?.billing_address ?? {}) as Row;
  const ship = (r?.shipping_address && Object.keys(r.shipping_address).length ? r.shipping_address : null) as Row | null;
  const to = ship ?? ba;
  const intra = String(s.state_code) === String(d.place_of_supply);
  const sum = (k: string) => goods.reduce((a, l) => a + BigInt(String(l[k] ?? 0)), 0n);
  const mode = tr.mode ?? '1';
  const tid = String(tr.transporterId ?? '').trim().toUpperCase();
  const vehicle = String(tr.vehicleNo ?? '').replace(/[\s-]/g, '').toUpperCase();
  const payload: EwayPayload = {
    supplyType: 'O', subSupplyType: t.sub, docType: t.code, docNo: String(d.number ?? ''), docDate: d.doc_date ? ddmmyyyy(String(d.doc_date)) : '',
    fromGstin: String(s.gstin ?? '').toUpperCase(), fromTrdName: String(s.legal_name ?? s.trade_name ?? ''), fromAddr1: String(sa.line1 ?? ''), ...(sa.line2 ? { fromAddr2: String(sa.line2) } : {}),
    fromPlace: String(sa.city ?? ''), fromPincode: Number(sa.pincode ?? 0), fromStateCode: Number(s.state_code), actFromStateCode: Number(s.state_code),
    toGstin: String(r?.gstin ?? '').toUpperCase() || 'URP', toTrdName: String(r?.name ?? ''), toAddr1: String(to.line1 ?? ''), ...(to.line2 ? { toAddr2: String(to.line2) } : {}),
    toPlace: String(to.city ?? ''), toPincode: Number(to.pincode ?? 0), toStateCode: Number(d.place_of_supply), actToStateCode: Number((ship?.stateCode as string | undefined) ?? d.place_of_supply),
    transactionType: 1, totalValue: rupees(sum('taxable_paise')), cgstValue: rupees(sum('cgst_paise')), sgstValue: rupees(sum('sgst_paise')), igstValue: rupees(sum('igst_paise')),
    cessValue: rupees(sum('cess_paise')), totInvValue: rupees(sum('line_total_paise')), transMode: mode, transDistance: String(tr.distanceKm ?? '').trim(),
    ...(tr.transporterName ? { transporterName: String(tr.transporterName).trim() } : {}), ...(tid ? { transporterId: tid } : {}),
    ...(tr.transDocNo ? { transDocNo: String(tr.transDocNo).trim() } : {}), ...(tr.transDocDate ? { transDocDate: ddmmyyyy(String(tr.transDocDate)) } : {}),
    ...(vehicle ? { vehicleNo: vehicle, vehicleType: 'R' as const } : {}),
    itemList: goods.map((l) => ({
      productName: String(l.item_name ?? '').slice(0, 100), hsnCode: Number(String(l.hsn_sac ?? '').replace(/\D/g, '') || 0), quantity: Number(l.quantity), qtyUnit: ewayUnit(l.unit as string),
      taxableAmount: rupees(l.taxable_paise), sgstRate: intra ? Number(l.tax_rate_bp) / 200 : 0, cgstRate: intra ? Number(l.tax_rate_bp) / 200 : 0, igstRate: intra ? 0 : Number(l.tax_rate_bp) / 100, cessRate: Number(l.cess_rate_bp ?? 0) / 100,
    })),
  };
  const problems = validateEwayPayload(payload);
  if (!['issued'].includes(String(d.status))) problems.unshift({ code: '302', message: 'The document must be issued before an e-way bill can be made.' });
  if (!(['bill_of_supply'].includes(d.doc_type as string)) && !intra && payload.cgstValue > 0) problems.push({ code: '303', message: 'The tax on this document does not match the place of supply.' });
  return { payload, problems };
}

async function load(tx: any, t: TenantSession, documentId: string) {
  const full = await getDocumentTx(tx, documentId);
  if (!full) throw new ValidationError('Document not found.');
  const d = full.document as Row;
  const [business] = await tx`select legal_name, trade_name, gstin, state_code, address from business where id = ${t.businessId}`;
  const supplier = (d.supplier_snapshot as Row | null) ?? business;
  const recipient = (d.recipient_snapshot as Row | null) ?? (d.party_id ? (await tx`select name, gstin, state_code, billing_address, shipping_address from party where id = ${d.party_id}`)[0] ?? null : null);
  return { doc: d, lines: full.lines as Row[], supplier: supplier as Row, recipient: recipient as Row | null };
}

/** What an e-way bill for this document would say, whether it is needed, the bills already made, and anything to fix. Saves nothing. */
export async function ewayOverview(sql: Sql, t: TenantSession, documentId: string, transport: Transport | null = null) {
  return inTenant(sql, t, 'document.read', async (tx) => {
    const d = await load(tx, t, documentId);
    const bills = await tx`select id, ewb_number, status, valid_until, vehicle_no, transporter_id, distance_km, trans_mode, error_message, generated_at, cancelled_at, cancel_reason, created_at
                             from eway_bill where document_id = ${documentId} order by created_at desc`;
    const built = transport ? buildEwayPayload({ ...d, transport }) : null;
    const now = new Date();
    return { advice: ewayAdvice(d.doc, d.lines), bills: bills.map((b) => Object.assign(b, { extend: ewayExtendWindow(b as any, now) })), payload: built?.payload ?? null, problems: built?.problems ?? [] };
  });
}

/** The explanation of a portal refusal, in plain words. The portal's own code stays in the message for the partner's support. */
export function explainEwayError(code: string, message: string): string {
  if (code === '604') return `${message} Cancel it first if you need a new one.`;
  if (code === '238') return 'The portal says the buyer GSTIN is not active, so it will not make an e-way bill. Check the GSTIN with the customer.';
  return `${message} (portal code ${code})`;
}

export class EwayInvalidError extends ValidationError {
  constructor(public problems: EwayProblem[]) {
    super(`Fix these before the e-way bill can be made: ${problems.slice(0, 6).map((p, i) => `${i + 1}) ${p.message}`).join(' ')}`);
  }
}

/** Asks the partner for an e-way bill. A bill that is already active for the document blocks a second one. Needs the right to submit. */
export async function createEwayBill(sql: Sql, t: TenantSession, gsp: GspClient, documentId: string, transport: Transport) {
  const ctx = await inTenant(sql, t, 'einvoice.submit', async (tx) => {
    const d = await load(tx, t, documentId);
    const [active] = await tx`select ewb_number from eway_bill where document_id = ${documentId} and status in ('active', 'extended')`;
    if (active) throw new ValidationError(`This document already has an e-way bill (${active.ewb_number}). Cancel it first if you need a new one.`);
    const built = buildEwayPayload({ ...d, transport });
    if (!built.payload || built.problems.length) throw new EwayInvalidError(built.problems);
    return { payload: built.payload };
  });
  const p = ctx.payload;
  const save = (status: 'active' | 'failed', extra: { result?: { ewbNo: string; ewbDate: string; validUpto: string }; error?: string }) =>
    inTenant(sql, t, 'einvoice.submit', async (tx) => {
      const [row] = await tx`insert into eway_bill (business_id, document_id, ewb_number, valid_until, vehicle_no, transporter_id, distance_km, trans_mode, status, error_message, payload, response, generated_at)
        values (${t.businessId}, ${documentId}, ${extra.result?.ewbNo ?? null}, ${extra.result?.validUpto ?? null}, ${p.vehicleNo ?? null}, ${p.transporterId ?? null}, ${Number(p.transDistance)}, ${p.transMode ?? '1'},
                ${status}, ${extra.error ?? null}, ${tx.json(p as any)}, ${extra.result ? tx.json(extra.result as any) : null}, ${extra.result?.ewbDate ?? null}) returning id`;
      return row!.id as string;
    });
  try {
    const result = await gsp.generateEwayBill(p as unknown as Record<string, unknown>);
    const id = await save('active', { result });
    return { id, ewbNumber: result.ewbNo, validUntil: result.validUpto };
  } catch (e) {
    if (!isGspError(e)) throw e;
    const message = e.kind === 'transient' ? 'The GST portal is not available right now. Try again in a few minutes.' : e.kind === 'auth' ? 'Kora could not sign in to the GST partner. Ask the person who set it up to check the credentials.' : explainEwayError(e.code, e.message);
    await save('failed', { error: message }).catch(() => undefined);
    throw new ValidationError(message);
  }
}

const CANCEL_REASONS: Record<string, EwayCancelReason> = { duplicate: '1', order_cancelled: '2', mistake: '3', other: '4' };

/** Cancels a bill within 24 hours of making it. The portal enforces the same limit. */
export async function cancelEwayBill(sql: Sql, t: TenantSession, gsp: GspClient, ewayId: string, a: { reason: string; remark: string }, now = new Date()) {
  const code = CANCEL_REASONS[a.reason] ?? (['1', '2', '3', '4'].includes(a.reason) ? (a.reason as EwayCancelReason) : null);
  if (!code) throw new ValidationError('Choose why the e-way bill is cancelled.', 'reason');
  const remark = str(a.remark, 'Remark', { required: true, max: 100 })!;
  const bill = await inTenant(sql, t, 'einvoice.submit', async (tx) => {
    const [b] = await tx`select id, ewb_number, status, generated_at from eway_bill where id = ${ewayId} for update`;
    if (!b) throw new ValidationError('E-way bill not found.');
    if (!['active', 'extended'].includes(b.status as string)) throw new ValidationError('Only an active e-way bill can be cancelled.');
    if (b.generated_at && now.getTime() - new Date(b.generated_at as string).getTime() > 24 * 3600_000) throw new ValidationError('An e-way bill can be cancelled only within 24 hours of making it.');
    return b;
  });
  try {
    await gsp.cancelEwayBill({ ewbNo: String(bill.ewb_number), reason: code, remark });
  } catch (e) {
    if (!isGspError(e)) throw e;
    throw new ValidationError(e.kind === 'transient' ? 'The GST portal is not available right now. Try again in a few minutes.' : explainEwayError(e.code, e.message));
  }
  await inTenant(sql, t, 'einvoice.submit', (tx) => tx`update eway_bill set status = 'cancelled', cancelled_at = now(), cancel_reason = ${remark} where id = ${ewayId}`);
  return { ok: true };
}

const EXTEND_REASONS: Record<string, EwayExtendReason> = { natural_calamity: 1, law_and_order: 2, transshipment: 4, accident: 5, other: 99 };
const HOUR = 3600_000;

/** When a bill may be extended: from 8 hours before its validity ends to 8 hours after, and never 360 days or more after it was made. */
export function ewayExtendWindow(b: { status: string; valid_until: string | Date | null; generated_at: string | Date | null }, now = new Date()): { open: boolean; opensAt: string | null; closesAt: string | null } {
  if (!['active', 'extended'].includes(b.status) || !b.valid_until) return { open: false, opensAt: null, closesAt: null };
  const end = new Date(b.valid_until).getTime();
  let closes = end + 8 * HOUR;
  if (b.generated_at) closes = Math.min(closes, new Date(b.generated_at).getTime() + 360 * 24 * HOUR);
  const opens = end - 8 * HOUR;
  return { open: now.getTime() >= opens && now.getTime() <= closes, opensAt: new Date(opens).toISOString(), closesAt: new Date(closes).toISOString() };
}

export interface EwayExtendInput {
  reason: string; remark: string;
  /** Where the goods are now. */
  place: string; stateCode: string; pincode: string; address?: string | null;
  /** Kilometres still to go, not more than the distance on the bill. */
  remainingKm: string | number;
  /** 1 road, 2 rail, 3 air, 4 ship, 5 in transit (waiting somewhere, not moving). */
  mode: string;
  vehicleNo?: string | null; transDocNo?: string | null; transDocDate?: string | null;
  /** Only when mode is 5: R on the road, W in a warehouse, O anywhere else. */
  transitType?: string | null;
}

const isoToPortalDate = (d: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d); return m ? `${m[3]}/${m[2]}/${m[1]}` : null; };

/**
 * Extends an active bill when the goods cannot arrive in time (a flood, a breakdown, a transshipment). The portal allows it from
 * 8 hours before the validity ends to 8 hours after, with the reason, where the goods are now and the distance still to go.
 */
export async function extendEwayBill(sql: Sql, t: TenantSession, gsp: GspClient, ewayId: string, a: EwayExtendInput, now = new Date()) {
  const reason = EXTEND_REASONS[a.reason];
  if (!reason) throw new ValidationError('Choose why the e-way bill needs more time.', 'reason');
  const remark = str(a.remark, 'Remark', { required: true, max: 50 })!;
  const place = str(a.place, 'Where the goods are now', { required: true, max: 50 })!;
  const stateCode = String(a.stateCode ?? '').padStart(2, '0');
  if (!STATE_NAMES[stateCode]) throw new ValidationError('Choose the state the goods are in now.', 'stateCode');
  const pincode = String(a.pincode ?? '').trim();
  if (!/^[1-9]\d{5}$/.test(pincode)) throw new ValidationError('The pincode where the goods are now must be 6 digits.', 'pincode');
  const km = Number(String(a.remainingKm ?? '').trim());
  if (!Number.isInteger(km) || km < 1) throw new ValidationError('The distance still to go must be a whole number of kilometres, 1 or more.', 'remainingKm');
  const mode = String(a.mode ?? '');
  if (!['1', '2', '3', '4', '5'].includes(mode)) throw new ValidationError('Choose how the goods travel now.', 'mode');
  const vehicleNo = (a.vehicleNo ?? '').replace(/[\s-]/g, '').toUpperCase();
  if (mode === '1' && !VEHICLE_NUMBER.test(vehicleNo)) throw new ValidationError('By road, give the vehicle number, like MH12AB1234.', 'vehicleNo');
  if (vehicleNo && !VEHICLE_NUMBER.test(vehicleNo)) throw new ValidationError('The vehicle number looks wrong. Write it like MH12AB1234.', 'vehicleNo');
  const transDocNo = (a.transDocNo ?? '').trim();
  if (['2', '3', '4'].includes(mode) && !transDocNo) throw new ValidationError('By rail, air or ship, give the transport document number.', 'transDocNo');
  if (transDocNo.length > 15) throw new ValidationError('The transport document number can be at most 15 characters.', 'transDocNo');
  const transDocDate = a.transDocDate ? isoToPortalDate(a.transDocDate) : '';
  if (transDocDate === null) throw new ValidationError('The transport document date is not a date.', 'transDocDate');
  const transitType = mode === '5' ? String(a.transitType ?? '') : '';
  if (mode === '5' && !['R', 'W', 'O'].includes(transitType)) throw new ValidationError('Say where the goods are waiting: on the road, in a warehouse or somewhere else.', 'transitType');
  const address = (a.address ?? '').trim().slice(0, 120);

  const bill = await inTenant(sql, t, 'einvoice.submit', async (tx) => {
    const [b] = await tx`select id, ewb_number, status, valid_until, generated_at, distance_km from eway_bill where id = ${ewayId} for update`;
    if (!b) throw new ValidationError('E-way bill not found.');
    if (!['active', 'extended'].includes(b.status as string) || !b.ewb_number) throw new ValidationError('Only an active e-way bill can be extended.');
    const w = ewayExtendWindow(b as any, now);
    if (!w.open) {
      const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      throw new ValidationError(now.getTime() < new Date(w.opensAt!).getTime()
        ? `This bill can be extended from ${when(w.opensAt!)}, 8 hours before it runs out.`
        : 'The time to extend this bill has passed. Make a new e-way bill for the rest of the journey.');
    }
    if (b.distance_km && km > Number(b.distance_km)) throw new ValidationError(`The distance still to go cannot be more than the ${b.distance_km} km on the bill.`, 'remainingKm');
    return b;
  });
  let r: { validUpto: string };
  try {
    r = await gsp.extendEwayBill({
      ewbNo: Number(bill.ewb_number), vehicleNo, fromPlace: place, fromState: Number(stateCode), fromPincode: Number(pincode), remainingDistance: km,
      transDocNo, transDocDate, transMode: mode as '1', extnRsnCode: reason, extnRemarks: remark,
      consignmentStatus: mode === '5' ? 'T' : 'M', transitType: transitType as '', addressLine1: address.slice(0, 40), addressLine2: address.slice(40, 80), addressLine3: address.slice(80, 120),
    });
  } catch (e) {
    if (!isGspError(e)) throw e;
    throw new ValidationError(e.kind === 'transient' ? 'The GST portal is not available right now. Try again in a few minutes.' : explainEwayError(e.code, e.message));
  }
  await inTenant(sql, t, 'einvoice.submit', (tx) => tx`update eway_bill set status = 'extended', valid_until = ${r.validUpto},
    vehicle_no = coalesce(${vehicleNo || null}, vehicle_no), trans_mode = coalesce(${mode === '5' ? null : mode}, trans_mode) where id = ${ewayId}`);
  return { ok: true, validUntil: r.validUpto };
}

const VEHICLE_REASONS: Record<string, EwayVehicleReason> = { breakdown: '1', transshipment: '2', other: '3', first_time: '4' };

export interface EwayVehicleInput {
  /** first_time when the bill was made without a vehicle; breakdown, transshipment or other when it changes. */
  reason: string; remark: string;
  /** Where the goods leave from with this vehicle. */
  place: string; stateCode: string;
  mode: string; vehicleNo?: string | null; transDocNo?: string | null; transDocDate?: string | null;
}

/**
 * Puts the vehicle (Part B) on a bill that was made without one, or changes it on the way. Only while the bill is valid. When the
 * first vehicle goes on, the validity starts then, so the new end the portal gives is stored.
 */
export async function updateEwayVehicle(sql: Sql, t: TenantSession, gsp: GspClient, ewayId: string, a: EwayVehicleInput, now = new Date()) {
  const reasonCode = VEHICLE_REASONS[a.reason];
  if (!reasonCode) throw new ValidationError('Choose why the vehicle is added or changed.', 'reason');
  const remark = str(a.remark, 'Remark', { required: true, max: 50 })!;
  const place = str(a.place, 'Where the goods leave from', { required: true, max: 50 })!;
  const stateCode = String(a.stateCode ?? '').padStart(2, '0');
  if (!STATE_NAMES[stateCode]) throw new ValidationError('Choose the state the goods leave from.', 'stateCode');
  const mode = String(a.mode ?? '');
  if (!['1', '2', '3', '4'].includes(mode)) throw new ValidationError('Choose how the goods travel.', 'mode');
  const vehicleNo = (a.vehicleNo ?? '').replace(/[\s-]/g, '').toUpperCase();
  if (mode === '1' && !VEHICLE_NUMBER.test(vehicleNo)) throw new ValidationError('By road, give the vehicle number, like MH12AB1234.', 'vehicleNo');
  if (vehicleNo && !VEHICLE_NUMBER.test(vehicleNo)) throw new ValidationError('The vehicle number looks wrong. Write it like MH12AB1234.', 'vehicleNo');
  const transDocNo = (a.transDocNo ?? '').trim();
  if (['2', '3', '4'].includes(mode) && !transDocNo) throw new ValidationError('By rail, air or ship, give the transport document number.', 'transDocNo');
  if (transDocNo.length > 15) throw new ValidationError('The transport document number can be at most 15 characters.', 'transDocNo');
  const transDocDate = a.transDocDate ? isoToPortalDate(a.transDocDate) : '';
  if (transDocDate === null) throw new ValidationError('The transport document date is not a date.', 'transDocDate');

  const bill = await inTenant(sql, t, 'einvoice.submit', async (tx) => {
    const [b] = await tx`select id, ewb_number, status, valid_until, vehicle_no from eway_bill where id = ${ewayId} for update`;
    if (!b) throw new ValidationError('E-way bill not found.');
    if (!['active', 'extended'].includes(b.status as string) || !b.ewb_number) throw new ValidationError('Only an active e-way bill can have its vehicle changed.');
    if (b.valid_until && now.getTime() > new Date(b.valid_until as string).getTime()) throw new ValidationError('This e-way bill has run out, so its vehicle cannot be changed. Extend it first, within 8 hours of the end.');
    if (reasonCode === '4' && b.vehicle_no) throw new ValidationError('This bill already has a vehicle. Choose breakdown, transshipment or other to change it.', 'reason');
    return b;
  });
  let r: { validUpto: string | null };
  try {
    r = await gsp.updateEwayVehicle({ ewbNo: Number(bill.ewb_number), vehicleNo, fromPlace: place, fromState: Number(stateCode), reasonCode, reasonRem: remark, transDocNo, transDocDate, transMode: mode as '1', vehicleType: 'R' });
  } catch (e) {
    if (!isGspError(e)) throw e;
    throw new ValidationError(e.kind === 'transient' ? 'The GST portal is not available right now. Try again in a few minutes.' : explainEwayError(e.code, e.message));
  }
  await inTenant(sql, t, 'einvoice.submit', (tx) => tx`update eway_bill set vehicle_no = ${vehicleNo || null}, trans_mode = ${mode},
    valid_until = coalesce(${r.validUpto}::timestamptz, valid_until) where id = ${ewayId}`);
  return { ok: true, validUntil: r.validUpto };
}

/**
 * The JSON to upload on the e-way bill portal's bulk generation page, for a business that has no partner connection yet.
 * It is the same payload Kora sends a partner, wrapped the way the bulk tool expects. Not checked against the live tool.
 */
export async function ewayPortalJson(sql: Sql, t: TenantSession, documentId: string, transport: Transport) {
  return inTenant(sql, t, 'document.read', async (tx) => {
    const built = buildEwayPayload({ ...(await load(tx, t, documentId)), transport });
    if (!built.payload || built.problems.length) throw new EwayInvalidError(built.problems);
    return { version: '1.0.0421', billLists: [built.payload] };
  });
}
