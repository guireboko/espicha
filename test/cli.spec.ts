import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { expect as withMatcher } from '../dist/test.js';

const CHANNEL = process.env.ESPICHA_CHANNEL ?? (process.env.CI ? '' : process.platform === 'win32' ? 'msedge' : 'chrome');
const SHOP = 'test/fixtures/shop.html';

function cli(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const all = ['dist/cli.js', ...args, ...(CHANNEL ? ['--channel', CHANNEL] : [])];
    const child = spawn(process.execPath, all);
    let out = '';
    let err = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (err += data));
    child.on('close', (code) => done({ code, out, err }));
  });
}

test('prints what broke, writes pictures and exits with 1', async ({}, info) => {
  const folder = info.outputPath('pictures');
  const { code, out } = await cli(SHOP, '--viewport', '1280x800', '--out', folder);
  expect(code).toBe(1);
  expect(out).toContain('SPILL      "Add to cart"');
  expect(out).toContain('15 texts stretched, 2 problems');
  const picture = readFileSync(join(folder, '01-clipped-1280.png'));
  expect(picture.subarray(1, 4).toString()).toBe('PNG');
});

test('exits with 0 when nothing broke', async ({}, info) => {
  const file = info.outputPath('fine.html');
  writeFileSync(file, '<!doctype html><title>x</title><p>Plain text that wraps.</p>');
  const { code, out } = await cli(file, '--no-pictures');
  expect(code).toBe(0);
  expect(out.match(/1 text stretched, nothing broke/g)).toHaveLength(2);
});

test('prints JSON', async ({}, info) => {
  const folder = info.outputPath('none');
  const { code, out } = await cli(SHOP, '--viewport', '1280x800', '--json', '--no-pictures', '--out', folder);
  expect(code).toBe(1);
  const [report] = JSON.parse(out) as [{ findings: { kind: string }[] }];
  expect(report.findings.map((f) => f.kind)).toEqual(['clipped', 'spill']);
  expect(existsSync(folder)).toBe(false);
});

test('exits with 2 when a page could not be checked, and still checks the others', async () => {
  const server = createServer((_, response) => response.writeHead(404).end('Not found, sorry')).listen(0);
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address() as AddressInfo;
  const { code, out, err } = await cli(`http://localhost:${port}/`, SHOP, '--viewport', '1280x800', '--no-pictures');
  server.close();
  expect(code).toBe(2);
  expect(err).toContain('the server answered 404');
  expect(out).toContain('2 problems');
});

test('exits with 2 on wrong usage', async () => {
  for (const [args, message] of [
    [[], 'give at least one URL'],
    [['missing.html'], 'no such file'],
    [[SHOP, '--viewport', 'wide'], '--viewport must look like'],
    [[SHOP, '--growth', '0'], '--growth must be'],
    [[SHOP, '--within', '#nope'], 'nothing matches --within'],
  ] as const) {
    const { code, err } = await cli(...args);
    expect(err).toContain(message);
    expect(code).toBe(2);
  }
});

test('the matcher passes, and fails with the report and the pictures', async ({ page }) => {
  await page.setContent('<p>Plain text that wraps.</p>');
  await withMatcher(page).toFitLongerText();

  await page.setContent('<p id="x" style="width: 70px; overflow: hidden; white-space: nowrap">In stock</p>');
  const error = await withMatcher(page).toFitLongerText().then(() => null, (e: Error) => e);
  expect(error?.message).toContain('CLIPPED    "In stock"  #x');
  expect(test.info().attachments.map((a) => a.name)).toEqual(['espicha-1-clipped.png']);
});
