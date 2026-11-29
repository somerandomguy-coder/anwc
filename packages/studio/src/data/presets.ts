import { snapshotSchema } from '@anwc/protocol';
import type { StudioPreset } from '../types.js';
// One recorded file shared with the CLI's /api/presets (scripts/record-studio-captures.mjs writes it).
import recorded from '../../../cli/src/studio-recorded.json' with { type: 'json' };

/** Built-in examples: real captures of the example apps, validated at load. */
export const STUDIO_PRESETS: StudioPreset[] = (recorded as unknown as StudioPreset[]).map((example) => ({
  ...example,
  snapshot: snapshotSchema.parse(example.snapshot)
}));
