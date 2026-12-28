const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstin(state = '27', digits4 = '1234', letters5 = 'ZZZZZ') {
  const b = `${state}${letters5}${String(digits4).padStart(4, '0')}Z1Z`;
  let t = 0;
  for (let i = 0; i < 14; i++) { const v = C.indexOf(b[i]) * (i % 2 === 0 ? 1 : 2); t += Math.floor(v / 36) + (v % 36); }
  return b + C[(36 - (t % 36)) % 36];
}

/**
 * A valid GSTIN no other run is likely to have picked: five random letters and four random digits (about 10^11 choices), and never the
 * same one twice in this process. The scripts share one database, and a random 4-digit tail alone gave 9,000 choices, so two
 * businesses in one run sometimes asked for the same GSTIN and the run failed with a 409.
 */
const used = new Set();
export function uniqueGstin(state = '27') {
  const L = 'ABCDEFGHIJKLMNOPQRSTUVWXY';
  for (;;) {
    const letters = Array.from({ length: 5 }, () => L[Math.floor(Math.random() * L.length)]).join('');
    const g = gstin(state, String(Math.floor(Math.random() * 10000)), letters);
    if (!used.has(g)) { used.add(g); return g; }
  }
}
