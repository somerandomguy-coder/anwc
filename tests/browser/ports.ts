function readPort(name: string, defaultPort: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultPort;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 65_535) {
    throw new Error(`Invalid ${name}=${raw}`);
  }
  return Math.trunc(value);
}

/** Playwright example-app ports (override per worktree via ANWC_*_PORT). */
export const ANWC_PORTS = {
  shop: readPort('ANWC_SHOP_PORT', 4173),
  landing: readPort('ANWC_LANDING_PORT', 4176),
  dashboard: readPort('ANWC_DASHBOARD_PORT', 4177),
  lab: readPort('ANWC_LAB_PORT', 4178)
} as const;

export function shopOrigin(): string {
  return `http://127.0.0.1:${ANWC_PORTS.shop}`;
}

export function landingOrigin(): string {
  return `http://127.0.0.1:${ANWC_PORTS.landing}`;
}

export function dashboardOrigin(): string {
  return `http://127.0.0.1:${ANWC_PORTS.dashboard}`;
}

export function labOrigin(): string {
  return `http://127.0.0.1:${ANWC_PORTS.lab}`;
}
