import { capture, configureRuntime, modelOcclusion } from '@anwc/runtime';

declare global {
  interface Window {
    __ANWC_TEST__?: { capture: typeof capture; configureRuntime: typeof configureRuntime; modelOcclusion: typeof modelOcclusion };
  }
}

window.__ANWC_TEST__ = { capture, configureRuntime, modelOcclusion };
