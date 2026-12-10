import { describe, expect, test } from 'vitest';
import { parseTryArguments } from '../../packages/cli/src/try.js';

describe('try CLASS_NOT_GENERATED', () => {
  test('parseTryArguments accepts a class-on edit for runtime refusal', () => {
    const parsed = parseTryArguments([
      'try', 'http://127.0.0.1:4178/?case=band-clip',
      '--edit', 'class-on:examples/tools-lab/src/main.tsx:29 __anwc_not_generated__',
      '--from', '640', '--to', '800',
    ]);
    expect(parsed.edits[0]?.kind).toBe('class-on');
  });
});