'use client';
import { useCallback, useEffect, useState } from 'react';
import { STATE_NAMES } from '@kora/tax';
import { api } from '../lib/client';

type Bill = { id: string; ewb_number: string | null; status: string; valid_until: string | null; vehicle_no: string | null; distance_km: number | null; error_message: string | null; generated_at: string | null; cancel_reason: string | null;
  extend?: { open: boolean; opensAt: string | null; closesAt: string | null } };
type Extend = { id: string; reason: string; remark: string; place: string; stateCode: string; pincode: string; remainingKm: string; mode: string; vehicleNo: string; transDocNo: string; transDocDate: string; transitType: string };
type Vehicle = { id: string; first: boolean; reason: string; remark: string; place: string; stateCode: string; mode: string; vehicleNo: string; transDocNo: string; transDocDate: string };
const VEHICLE_REASONS: [string, string][] = [['breakdown', 'Vehicle broke down'], ['transshipment', 'Transshipment'], ['other', 'Other']];
const EXTEND_REASONS: [string, string][] = [['natural_calamity', 'Natural calamity'], ['law_and_order', 'Law and order'], ['transshipment', 'Transshipment'], ['accident', 'Accident'], ['other', 'Other']];
const NOW_MODES: [string, string][] = [['1', 'Road'], ['2', 'Rail'], ['3', 'Air'], ['4', 'Ship'], ['5', 'Waiting, not moving']];
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
type Overview = { advice: { applies: boolean; supported: boolean; message: string }; bills: Bill[]; problems: { code: string; message: string }[] };
const MODES: [string, string][] = [['1', 'Road'], ['2', 'Rail'], ['3', 'Air'], ['4', 'Ship']];
const STATUS: Record<string, string> = { active: 'Active', extended: 'Extended', cancelled: 'Cancelled', failed: 'Not made', pending: 'Waiting' };

/** The e-way bill for goods on an issued document: whether it is needed, the journey, the bills made, and cancelling one. */
export default function EwayPanel({ documentId, canWrite }: { documentId: string; canWrite: boolean }) {
  const [o, setO] = useState<Overview | null>(null);
  const [f, setF] = useState({ mode: '1', distanceKm: '', vehicleNo: '', transporterId: '', transporterName: '', transDocNo: '', transDocDate: '' });
  const [problems, setProblems] = useState<{ code: string; message: string }[] | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState<{ id: string; reason: string; remark: string } | null>(null);
  const [ext, setExt] = useState<Extend | null>(null);
  const [veh, setVeh] = useState<Vehicle | null>(null);
  const setV = (k: keyof Vehicle) => (e: { target: { value: string } }) => setVeh(veh && { ...veh, [k]: e.target.value });
  const setE = (k: keyof Extend) => (e: { target: { value: string } }) => setExt(ext && { ...ext, [k]: e.target.value });

  const load = useCallback(async () => { setO(await api(`/api/documents/${documentId}/eway`)); }, [documentId]);
  useEffect(() => { void load().catch((e) => setErr(e.message)); }, [load]);

  const transport = () => ({ mode: f.mode, distanceKm: f.distanceKm, vehicleNo: f.vehicleNo || null, transporterId: f.transporterId || null, transporterName: f.transporterName || null, transDocNo: f.transDocNo || null, transDocDate: f.transDocDate || null });
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setProblems(null); };

  if (!o || !o.advice.supported) return null;
  const active = o.bills.find((b) => ['active', 'extended'].includes(b.status));

  return (
    <section className="panel" aria-label="E-way bill">
      <h2>E-way bill</h2>
      <p className={o.advice.applies ? 'warn' : 'muted'} style={{ marginTop: 0 }}>{o.advice.message}</p>
      {msg && <p className="ok" role="status">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      {o.bills.length > 0 && (
        <table className="t" aria-label="E-way bills made"><thead><tr><th>Number</th><th>Status</th><th>Valid until</th><th>Vehicle</th><th /></tr></thead>
          <tbody>{o.bills.map((b) => (
            <tr key={b.id}><td>{b.ewb_number ?? '-'}</td><td>{STATUS[b.status] ?? b.status}{b.error_message ? <span className="muted"> · {b.error_message}</span> : null}{b.cancel_reason ? <span className="muted"> · {b.cancel_reason}</span> : null}</td>
              <td>{b.valid_until ? new Date(b.valid_until).toLocaleString('en-IN') : ''}</td><td>{b.vehicle_no ?? ''}</td>
              <td className="n">
                {canWrite && b.extend?.open && <button className="link" onClick={() => { setCancel(null); setVeh(null); setExt({ id: b.id, reason: 'natural_calamity', remark: '', place: '', stateCode: '', pincode: '', remainingKm: '', mode: '1', vehicleNo: b.vehicle_no ?? '', transDocNo: '', transDocDate: '', transitType: 'R' }); }}>Extend</button>}
                {canWrite && ['active', 'extended'].includes(b.status) && (!b.valid_until || new Date(b.valid_until) > new Date()) && <button className="link" onClick={() => { setExt(null); setCancel(null); setVeh({ id: b.id, first: !b.vehicle_no, reason: b.vehicle_no ? 'breakdown' : 'first_time', remark: b.vehicle_no ? '' : 'First vehicle', place: '', stateCode: '', mode: '1', vehicleNo: '', transDocNo: '', transDocDate: '' }); }}>{b.vehicle_no ? 'Change vehicle' : 'Add vehicle'}</button>}
                {canWrite && ['active', 'extended'].includes(b.status) && <button className="link" onClick={() => { setExt(null); setVeh(null); setCancel({ id: b.id, reason: 'mistake', remark: '' }); }}>Cancel</button>}
                {canWrite && !b.extend?.open && b.extend?.opensAt && new Date(b.extend.opensAt) > new Date() && <span className="muted"> · can be extended from {when(b.extend.opensAt)}</span>}
              </td></tr>))}</tbody></table>)}
      {veh && canWrite && (
        <form aria-label="Vehicle for the e-way bill" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const { id, first, ...body } = veh;
          await api(`/api/documents/${documentId}/eway/${id}/vehicle`, { body });
          setVeh(null); await load(); setMsg(first ? 'Vehicle added to the e-way bill.' : 'Vehicle changed on the e-way bill.');
        }); }}>
          <h3 style={{ marginTop: 14 }}>{veh.first ? 'Add the vehicle (Part B)' : 'Change the vehicle'}</h3>
          <div className="row">
            {!veh.first && <div><label htmlFor="vh-why">Why</label><select id="vh-why" value={veh.reason} onChange={setV('reason')}>{VEHICLE_REASONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>}
            <div><label htmlFor="vh-rem">Remark</label><input id="vh-rem" maxLength={50} value={veh.remark} onChange={setV('remark')} required /></div>
          </div>
          <div className="row">
            <div><label htmlFor="vh-place">Leaving from</label><input id="vh-place" maxLength={50} value={veh.place} onChange={setV('place')} required /></div>
            <div><label htmlFor="vh-state">State</label><select id="vh-state" value={veh.stateCode} onChange={setV('stateCode')} required><option value="">Choose</option>
              {Object.entries(STATE_NAMES).filter(([c]) => !['96', '97', '99'].includes(c)).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></div>
            <div><label htmlFor="vh-mode">Mode</label><select id="vh-mode" value={veh.mode} onChange={setV('mode')}>{MODES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          </div>
          <div className="row">
            {veh.mode === '1'
              ? <div><label htmlFor="vh-veh">Vehicle number</label><input id="vh-veh" value={veh.vehicleNo} onChange={setV('vehicleNo')} placeholder="MH12AB1234" required /></div>
              : <>
                <div><label htmlFor="vh-doc">Transport document number</label><input id="vh-doc" maxLength={15} value={veh.transDocNo} onChange={setV('transDocNo')} required /></div>
                <div><label htmlFor="vh-dd">Transport document date</label><input id="vh-dd" type="date" value={veh.transDocDate} onChange={setV('transDocDate')} /></div></>}
          </div>
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button disabled={busy} style={{ flex: 'none' }}>{veh.first ? 'Add the vehicle' : 'Change the vehicle'}</button>
            <button type="button" className="secondary" style={{ flex: 'none' }} onClick={() => setVeh(null)}>Close</button>
          </div>
          <p className="muted">{veh.first ? 'The bill is valid from when the vehicle is added, for the distance on the bill.' : 'The bill keeps its validity. Possible only while it is valid.'}</p>
        </form>)}
      {ext && canWrite && (
        <form aria-label="Extend the e-way bill" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const { id, ...body } = ext;
          const r = await api(`/api/documents/${documentId}/eway/${id}/extend`, { body });
          setExt(null); await load(); setMsg(`E-way bill extended. It is now valid until ${when(r.validUntil)}.`);
        }); }}>
          <h3 style={{ marginTop: 14 }}>More time for this bill</h3>
          <div className="row">
            <div><label htmlFor="ex-why">Why</label><select id="ex-why" value={ext.reason} onChange={setE('reason')}>{EXTEND_REASONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><label htmlFor="ex-rem">Remark</label><input id="ex-rem" maxLength={50} value={ext.remark} onChange={setE('remark')} required placeholder="Flood on NH48" /></div>
          </div>
          <div className="row">
            <div><label htmlFor="ex-place">Where the goods are now</label><input id="ex-place" maxLength={50} value={ext.place} onChange={setE('place')} required /></div>
            <div><label htmlFor="ex-state">State</label><select id="ex-state" value={ext.stateCode} onChange={setE('stateCode')} required><option value="">Choose</option>
              {Object.entries(STATE_NAMES).filter(([c]) => !['96', '97', '99'].includes(c)).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></div>
            <div><label htmlFor="ex-pin">Pincode</label><input id="ex-pin" inputMode="numeric" maxLength={6} value={ext.pincode} onChange={setE('pincode')} required /></div>
            <div><label htmlFor="ex-km">Km still to go</label><input id="ex-km" inputMode="numeric" value={ext.remainingKm} onChange={setE('remainingKm')} required /></div>
          </div>
          <div className="row">
            <div><label htmlFor="ex-mode">Travelling by</label><select id="ex-mode" value={ext.mode} onChange={setE('mode')}>{NOW_MODES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            {ext.mode === '1' && <div><label htmlFor="ex-veh">Vehicle number</label><input id="ex-veh" value={ext.vehicleNo} onChange={setE('vehicleNo')} placeholder="MH12AB1234" required /></div>}
            {['2', '3', '4'].includes(ext.mode) && <>
              <div><label htmlFor="ex-doc">Transport document number</label><input id="ex-doc" maxLength={15} value={ext.transDocNo} onChange={setE('transDocNo')} required /></div>
              <div><label htmlFor="ex-dd">Transport document date</label><input id="ex-dd" type="date" value={ext.transDocDate} onChange={setE('transDocDate')} /></div></>}
            {ext.mode === '5' && <div><label htmlFor="ex-tt">Waiting where</label><select id="ex-tt" value={ext.transitType} onChange={setE('transitType')}><option value="R">On the road</option><option value="W">In a warehouse</option><option value="O">Somewhere else</option></select></div>}
          </div>
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button disabled={busy} style={{ flex: 'none' }}>Extend the bill</button>
            <button type="button" className="secondary" style={{ flex: 'none' }} onClick={() => setExt(null)}>Close</button>
          </div>
          <p className="muted">The portal allows this from 8 hours before the bill runs out to 8 hours after. The new end date depends on the distance still to go.</p>
        </form>)}
      {cancel && canWrite && (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/api/documents/${documentId}/eway/${cancel.id}/cancel`, { body: { reason: cancel.reason, remark: cancel.remark } }); setCancel(null); await load(); setMsg('E-way bill cancelled.'); }); }}>
          <div className="row">
            <div><label htmlFor="cr2">Why</label><select id="cr2" value={cancel.reason} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })}><option value="mistake">Data entry mistake</option><option value="duplicate">Duplicate</option><option value="order_cancelled">Order cancelled</option><option value="other">Other</option></select></div>
            <div><label htmlFor="cm2">Remark</label><input id="cm2" maxLength={100} value={cancel.remark} onChange={(e) => setCancel({ ...cancel, remark: e.target.value })} required /></div>
            <button className="danger" disabled={busy}>Confirm cancellation</button>
          </div>
          <p className="muted">Possible only within 24 hours of making the bill, and before the goods move.</p>
        </form>)}
      {canWrite && !active && (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api(`/api/documents/${documentId}/eway`, { body: { transport: transport() } }); await load(); setMsg(`E-way bill ${r.ewbNumber} made.`); }); }}>
          <h3 style={{ marginTop: 14 }}>The journey</h3>
          <div className="row">
            <div><label htmlFor="ew-mode">Mode</label><select id="ew-mode" value={f.mode} onChange={set('mode')}>{MODES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><label htmlFor="ew-km">Distance (km)</label><input id="ew-km" inputMode="numeric" value={f.distanceKm} onChange={set('distanceKm')} placeholder="From the portal's distance calculator" /></div>
          </div>
          {f.mode === '1' ? (
            <div className="row">
              <div><label htmlFor="ew-veh">Vehicle number</label><input id="ew-veh" value={f.vehicleNo} onChange={set('vehicleNo')} placeholder="MH12AB1234" /></div>
              <div><label htmlFor="ew-tid">Transporter GSTIN (if the transporter adds the vehicle)</label><input id="ew-tid" maxLength={15} value={f.transporterId} onChange={set('transporterId')} /></div>
              <div><label htmlFor="ew-tn">Transporter name</label><input id="ew-tn" value={f.transporterName} onChange={set('transporterName')} /></div>
            </div>) : (
            <div className="row">
              <div><label htmlFor="ew-doc">Transport document number</label><input id="ew-doc" value={f.transDocNo} onChange={set('transDocNo')} /></div>
              <div><label htmlFor="ew-dd">Transport document date</label><input id="ew-dd" type="date" value={f.transDocDate} onChange={set('transDocDate')} /></div>
            </div>)}
          {problems && problems.length > 0 && <ul className="error" role="alert">{problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul>}
          {problems && problems.length === 0 && <p className="ok" role="status">Everything the portal checks looks right.</p>}
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button disabled={busy} style={{ flex: 'none' }}>Make the e-way bill</button>
            <button type="button" className="secondary" style={{ flex: 'none' }} disabled={busy} onClick={() => void run(async () => setProblems((await api(`/api/documents/${documentId}/eway`, { body: { transport: transport(), check: true } })).problems))}>Check</button>
            <button type="button" className="secondary" style={{ flex: 'none' }} disabled={busy} onClick={() => void run(async () => {
              const j = await api(`/api/documents/${documentId}/eway/json`, { body: { transport: transport() } });
              const url = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' }));
              const a = document.createElement('a'); a.href = url; a.download = 'eway-bill.json'; a.click(); URL.revokeObjectURL(url);
              setMsg('Downloaded. Upload it on the e-way bill portal’s bulk generation page.');
            })}>Download JSON for the portal</button>
          </div>
          <p className="muted">Kora sends the bill through your GST partner. Until a partner is connected, download the JSON and upload it on the portal yourself.</p>
        </form>)}
    </section>
  );
}
