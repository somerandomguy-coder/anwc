import { capture, configureRuntime, explainApi } from './index.js';

declare global {
  interface Window {
    __ANWC__?: {
      version: string;
      capture: typeof capture;
      sourceForSite: (siteId: string) => null;
      explain: typeof explainApi;
    };
  }
}

configureRuntime({ runtimeVersion: '0.0.0' });
window.__ANWC__ = { version: '0.1', capture, sourceForSite: () => null, explain: explainApi };
