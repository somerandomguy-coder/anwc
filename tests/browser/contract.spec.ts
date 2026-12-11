import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { contractCheckUrl, contractExitCode, contractLearnUrl, parseContractCheckArguments, parseContractLearnArguments } from '../../packages/cli/src/contract.js';
import { contractCheckResultSchema, contractLearnResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const healthy = `${labOrigin()}/?case=band-clip&variant=healthy`;
const broken = `${labOrigin()}/?case=band-clip`;

test.describe('anwc contract', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180_000);

  test('learn then check healthy build: zero broken relations', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'anwc-contract-'));
    const file = join(dir, 'band-clip.contract');
    const learned = contractLearnResultSchema.parse(await contractLearnUrl(parseContractLearnArguments([
      'contract', 'learn', healthy, '--output', file, '--from', '480', '--to', '1100', '--step', '32'
    ])));
    expect(contractExitCode(learned)).toBe(0);
    expect(learned.summary.relations).toBeGreaterThan(0);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('layout.contract');

    const checked = contractCheckResultSchema.parse(await contractCheckUrl(parseContractCheckArguments([
      'contract', 'check', healthy, file, '--from', '480', '--to', '1100', '--step', '32'
    ])));
    expect(checked.summary.broken).toBe(0);
    expect(contractExitCode(checked)).toBe(0);
  });

  test('broken variant breaks at least one learned relation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'anwc-contract-'));
    const file = join(dir, 'band-clip.contract');
    await contractLearnUrl(parseContractLearnArguments([
      'contract', 'learn', healthy, '--output', file, '--from', '480', '--to', '1100', '--step', '32'
    ]));
    const checked = contractCheckResultSchema.parse(await contractCheckUrl(parseContractCheckArguments([
      'contract', 'check', broken, file, '--from', '480', '--to', '1100', '--step', '32'
    ])));
    expect(checked.summary.broken).toBeGreaterThan(0);
  });
});