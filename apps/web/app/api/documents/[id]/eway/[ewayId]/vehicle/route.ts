import { updateEwayVehicle, type EwayVehicleInput } from '@kora/core';
import { readJson, tenantRoute } from '../../../../../../../lib/server';

/**
 * Body: { reason: "first_time" | "breakdown" | "transshipment" | "other", remark, place, stateCode, mode: "1" road | "2" rail | "3" air
 * | "4" ship, vehicleNo?, transDocNo?, transDocDate? }. Puts the vehicle (Part B) on the bill or changes it, while the bill is valid.
 */
export const POST = tenantRoute(async ({ t, sql, req, params, svc }) => {
  const b = await readJson<Partial<Record<keyof EwayVehicleInput, string>>>(req);
  const s = (k: keyof EwayVehicleInput) => (b[k] === undefined || b[k] === null ? '' : String(b[k]));
  return updateEwayVehicle(sql, t, svc.gsp, params.ewayId!, {
    reason: s('reason'), remark: s('remark'), place: s('place'), stateCode: s('stateCode'), mode: s('mode'),
    vehicleNo: s('vehicleNo') || null, transDocNo: s('transDocNo') || null, transDocDate: s('transDocDate') || null,
  });
});
