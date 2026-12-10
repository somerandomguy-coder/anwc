/** @typedef {{ shop: number, landing: number, dashboard: number, lab: number }} AnwcPorts */

function readPort(name, defaultPort) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultPort;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 65_535) {
    throw new Error(`Invalid ${name}=${raw}`);
  }
  return Math.trunc(value);
}

/** @returns {AnwcPorts} */
export function anwcPorts() {
  return {
    shop: readPort('ANWC_SHOP_PORT', 4173),
    landing: readPort('ANWC_LANDING_PORT', 4176),
    dashboard: readPort('ANWC_DASHBOARD_PORT', 4177),
    lab: readPort('ANWC_LAB_PORT', 4178)
  };
}

/** @param {number} port */
export function labUrl(port, pathQuery = '') {
  const suffix = pathQuery.startsWith('/') || pathQuery.startsWith('?') ? pathQuery : `/${pathQuery}`;
  return `http://127.0.0.1:${port}${suffix}`;
}