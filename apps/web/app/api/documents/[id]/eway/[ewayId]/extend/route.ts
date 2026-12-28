import { extendEwayBill, type EwayExtendInput } from '@kora/core';
import { readJson, tenantRoute } from '../../../../../../../lib/server';

/**
 * Body: { reason: "natural_calamity" | "law_and_order" | "transshipment" | "accident" | "other", remark, place, stateCode, pincode,
 * address?, remainingKm, mode: "1" road | "2" rail | "3" air | "4" ship | "5" in transit, vehicleNo?, transDocNo?, transDocDate?,
 * transitType?: "R" | "W" | "O" }. Only from 8 hours before the bill runs out to 8 hours after.
 */
export const POST = tenantRoute(async ({ t, sql, req, params, svc }) => {
  const b = await readJson<Partial<Record<keyof EwayExtendInput, string>>>(req);
  const s = (k: keyof EwayExtendInput) => (b[k] === undefined || b[k] === null ? '' : String(b[k]));
  return extendEwayBill(sql, t, svc.gsp, params.ewayId!, {
    reason: s('reason'), remark: s('remark'), place: s('place'), stateCode: s('stateCode'), pincode: s('pincode'), address: s('address') || null,
    remainingKm: s('remainingKm'), mode: s('mode'), vehicleNo: s('vehicleNo') || null, transDocNo: s('transDocNo') || null,
    transDocDate: s('transDocDate') || null, transitType: s('transitType') || null,
  });
});
