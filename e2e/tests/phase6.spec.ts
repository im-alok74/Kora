import { expect, test } from '@playwright/test';
import { gstin, makeBusiness, signedIn, db } from '../helpers';

async function goodsInvoice(page: import('@playwright/test').Page, businessId: string, rate: string) {
  await db`update business set address = ${db.json({ line1: '12 MG Road', city: 'Pune', pincode: '411001' })} where id = ${businessId}`;
  await page.request.post('/api/parties', { data: { kind: 'customer', name: 'Bengaluru Builders', gstin: gstin('29'), stateCode: '29', billingAddress: { line1: '5 Lane', city: 'Bengaluru', pincode: '560001' } } });
  const party = (await (await page.request.get('/api/parties')).json()).parties[0];
  const d = await (await page.request.post('/api/documents', { data: { docType: 'tax_invoice', partyId: party.id, lines: [{ name: 'Steel rods', hsnSac: '7214', quantity: '10', rate, unit: 'KGS', taxRateBp: 1800, kind: 'goods' }] } })).json();
  await page.request.post(`/api/documents/${d.id}/issue`, { data: {} });
  return d.id as string;
}

test('an e-way bill is checked, made through the partner, shown with its validity, and cancelled', async ({ page, context }) => {
  const u = await signedIn(context);
  const b = await makeBusiness(u.userId);
  const id = await goodsInvoice(page, b.businessId, '6000');
  await page.goto(`/app/invoices/${id}`);
  const panel = page.getByRole('region', { name: 'E-way bill' });
  await expect(panel).toContainText('worth more than Rs 50,000');

  // an empty journey is explained, not sent
  await panel.getByRole('button', { name: 'Check' }).click();
  await expect(panel.getByRole('alert').filter({ hasText: 'distance must be a whole number' })).toBeVisible();

  await panel.getByLabel('Distance (km)').fill('840');
  await panel.getByLabel('Vehicle number').fill('mh12 ab 1234');
  await panel.getByRole('button', { name: 'Check' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'looks right' })).toBeVisible();

  await panel.getByRole('button', { name: 'Make the e-way bill' }).click();
  await expect(panel.getByRole('status').filter({ hasText: /E-way bill \d{12} made\./ })).toBeVisible();
  const row = panel.getByRole('table', { name: 'E-way bills made' }).getByRole('row').nth(1);
  await expect(row).toContainText('Active');
  await expect(row).toContainText('MH12AB1234');
  await expect(panel.getByRole('button', { name: 'Make the e-way bill' })).toHaveCount(0);          // one active bill at a time

  await row.getByRole('button', { name: 'Cancel' }).click();
  await panel.getByLabel('Remark').fill('Wrong vehicle');
  await panel.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'E-way bill cancelled.' })).toBeVisible();
  await expect(panel.getByRole('table', { name: 'E-way bills made' })).toContainText('Cancelled');
  await expect(panel.getByRole('button', { name: 'Make the e-way bill' })).toBeVisible();           // a new one can be made
});

test('a bill near its end offers Extend, asks where the goods are, and shows the portal\'s answer in words', async ({ page, context }) => {
  const u = await signedIn(context);
  const b = await makeBusiness(u.userId);
  const id = await goodsInvoice(page, b.businessId, '6000');
  const made = await (await page.request.post(`/api/documents/${id}/eway`, { data: { transport: { distanceKm: '150', vehicleNo: 'MH12AB1234' } } })).json();
  expect(made.ewbNumber).toMatch(/^\d{12}$/);
  await page.goto(`/app/invoices/${id}`);
  const panel = page.getByRole('region', { name: 'E-way bill' });
  const row = panel.getByRole('table', { name: 'E-way bills made' }).getByRole('row').nth(1);
  // a fresh one-day bill: not yet, and the panel says from when
  await expect(row).toContainText('can be extended from');
  await expect(row.getByRole('button', { name: 'Extend' })).toHaveCount(0);

  // two hours before its end in Kora's record: the button appears
  await db`update eway_bill set valid_until = now() + interval '2 hours' where document_id = ${id}`;
  await page.reload();
  await row.getByRole('button', { name: 'Extend' }).click();
  const form = panel.getByRole('form', { name: 'Extend the e-way bill' });
  await expect(form.getByLabel('Vehicle number')).toHaveValue('MH12AB1234');
  await form.getByLabel('Remark').fill('Flood on NH48');
  await form.getByLabel('Where the goods are now').fill('Belagavi');
  await form.getByLabel('State').selectOption('29');
  await form.getByLabel('Pincode').fill('590001');
  await form.getByLabel('Km still to go').fill('900');
  await form.getByRole('button', { name: 'Extend the bill' }).click();
  await expect(panel.getByRole('alert').filter({ hasText: 'cannot be more than the 150 km on the bill' })).toBeVisible();
  await form.getByLabel('Travelling by').selectOption('5');
  await expect(form.getByLabel('Vehicle number')).toHaveCount(0);
  await expect(form.getByLabel('Waiting where')).toBeVisible();
  // the partner still holds the real end (a day away), so it refuses; the refusal reaches the person as a sentence
  await form.getByLabel('Km still to go').fill('80');
  await form.getByRole('button', { name: 'Extend the bill' }).click();
  await expect(panel.getByRole('alert').filter({ hasText: '8 hours before it ends to 8 hours after' })).toBeVisible();
});

test('a bill made without a vehicle gets one added, and the vehicle can be changed after a breakdown', async ({ page, context }) => {
  const u = await signedIn(context);
  const b = await makeBusiness(u.userId);
  const id = await goodsInvoice(page, b.businessId, '6000');
  const made = await (await page.request.post(`/api/documents/${id}/eway`, { data: { transport: { distanceKm: '400', transporterId: gstin('27') } } })).json();
  expect(made.ewbNumber).toMatch(/^\d{12}$/);
  await page.goto(`/app/invoices/${id}`);
  const panel = page.getByRole('region', { name: 'E-way bill' });
  const row = panel.getByRole('table', { name: 'E-way bills made' }).getByRole('row').nth(1);
  await row.getByRole('button', { name: 'Add vehicle' }).click();
  let form = panel.getByRole('form', { name: 'Vehicle for the e-way bill' });
  await expect(form.getByLabel('Why')).toHaveCount(0);                                              // the first vehicle needs no reason
  await form.getByLabel('Leaving from').fill('Pune');
  await form.getByLabel('State').selectOption('27');
  await form.getByLabel('Vehicle number').fill('mh12ab1234');
  await form.getByRole('button', { name: 'Add the vehicle' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Vehicle added to the e-way bill.' })).toBeVisible();
  await expect(row).toContainText('MH12AB1234');

  await row.getByRole('button', { name: 'Change vehicle' }).click();
  form = panel.getByRole('form', { name: 'Vehicle for the e-way bill' });
  await form.getByLabel('Why').selectOption('breakdown');
  await form.getByLabel('Remark').fill('Axle broke near Satara');
  await form.getByLabel('Leaving from').fill('Satara');
  await form.getByLabel('State').selectOption('27');
  await form.getByLabel('Vehicle number').fill('MH14CD5678');
  await form.getByRole('button', { name: 'Change the vehicle' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Vehicle changed on the e-way bill.' })).toBeVisible();
  await expect(row).toContainText('MH14CD5678');
});

test('the JSON for the portal can be downloaded, and a service invoice is told it needs none', async ({ page, context }) => {
  const u = await signedIn(context);
  const b = await makeBusiness(u.userId);
  const id = await goodsInvoice(page, b.businessId, '500');
  await page.goto(`/app/invoices/${id}`);
  const panel = page.getByRole('region', { name: 'E-way bill' });
  await expect(panel).toContainText('Rs 50,000 or less');
  await panel.getByLabel('Distance (km)').fill('120');
  await panel.getByLabel('Vehicle number').fill('MH12AB1234');
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download JSON for the portal' }).click()]);
  expect(download.suggestedFilename()).toBe('eway-bill.json');
  const json = JSON.parse(await (await import('node:fs/promises')).readFile((await download.path())!, 'utf8'));
  expect(json.version).toBe('1.0.0421');
  expect(json.billLists[0]).toMatchObject({ docType: 'INV', fromPincode: 411001, toPincode: 560001, transDistance: '120', vehicleNo: 'MH12AB1234' });

  const sId = await (async () => {
    const party = (await (await page.request.get('/api/parties')).json()).parties[0];
    const d = await (await page.request.post('/api/documents', { data: { docType: 'tax_invoice', partyId: party.id, lines: [{ name: 'Consulting', hsnSac: '998313', quantity: '1', rate: '90000', taxRateBp: 1800, kind: 'service' }] } })).json();
    await page.request.post(`/api/documents/${d.id}/issue`, { data: {} });
    return d.id as string;
  })();
  await page.goto(`/app/invoices/${sId}`);
  await expect(page.getByRole('region', { name: 'E-way bill' })).toContainText('Services do not need an e-way bill');
});

test('the TDS report shows what customers will deduct and what is still to receive', async ({ page, context }) => {
  const u = await signedIn(context);
  await makeBusiness(u.userId);
  await page.request.post('/api/parties', { data: { kind: 'customer', name: 'Deductor Ltd', stateCode: '27' } });
  const party = (await (await page.request.get('/api/parties')).json()).parties[0];
  const d = await (await page.request.post('/api/documents', { data: { docType: 'tax_invoice', partyId: party.id, tdsBp: 1000, lines: [{ name: 'Consulting', hsnSac: '998313', quantity: '1', rate: '10000', taxRateBp: 0, kind: 'service' }] } })).json();
  await page.request.post(`/api/documents/${d.id}/issue`, { data: {} });
  await page.request.post(`/api/documents/${d.id}/payments`, { data: { amount: '400', method: 'tds' } });
  const r = await (await page.request.get('/api/reports/tds')).json();
  expect(r.rows).toHaveLength(1);
  expect(r.rows[0]).toMatchObject({ customer: 'Deductor Ltd', invoices: 1, expected: '100000', received: '40000', pending: '60000' });
  await page.goto('/app/reports');
  await page.getByRole('tab', { name: 'TDS deducted' }).or(page.getByRole('button', { name: 'TDS deducted' })).first().click();
  await expect(page.getByRole('table', { name: 'TDS deducted by customers' })).toContainText('Deductor Ltd');
});
