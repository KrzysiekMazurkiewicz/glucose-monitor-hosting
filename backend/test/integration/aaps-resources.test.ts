import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Ajv } from 'ajv';
import { parse } from 'yaml';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { OUT_WINDOW, buildRow, postBuild, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true });
ajv.addSchema({ $id: 'gh-spec', components: spec.components });
const validateBuild = ajv.compile({ $ref: 'gh-spec#/components/schemas/AapsBuild' });
const validateVersions = ajv.compile({ $ref: 'gh-spec#/components/schemas/AapsVersions' });
const validateProblem = ajv.compile({ $ref: 'gh-spec#/components/schemas/Problem' });
const schemaErrors = (v: { errors?: { instancePath?: string; message?: string }[] | null }) =>
  (v.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`).join('; ');

const countBuilds = async (fx: AapsFixture) => Number((await fx.h.ctx.db.query('SELECT count(*)::int AS n FROM aaps_builds')).rows[0].n);
const jobNames = (fx: AapsFixture) => {
  const dir = join(fx.h.aaps.vault.root, 'jobs');
  return existsSync(dir) ? readdirSync(dir) : [];
};

describe('AAPS: obraz buildera i stan waiting_resources', () => {
  it('POST wersji bez obrazu → 409 problem+json, pusta kolejka; lista wersji niesie builderAvailable', async () => {
    expect(spec.components.schemas.AapsBuild.properties.status.enum).toContain('waiting_resources');
    expect(spec.components.schemas.AapsBuild.required).toEqual(expect.arrayContaining(['waitReason', 'nextAttemptAt', 'attemptCount']));
    expect(spec.components.schemas.AapsVersion.required).toEqual(expect.arrayContaining(['builderAvailable', 'unavailableReason']));
    expect(spec.components.schemas.AapsVersion.properties.unavailableReason.enum).toEqual(['no_builder_image', null]);
    expect(spec.paths['/v1/me/aaps/builds'].post.responses['409']).toBeDefined();

    f = await setup();
    const { h, token } = f;
    const listed = await h.api('GET', '/v1/me/aaps/versions', { token });
    expect(listed.status).toBe(200);
    expect(validateVersions(listed.json), schemaErrors(validateVersions)).toBe(true);
    expect(listed.json.versions.find((v: { version: string }) => v.version === '3.4.2.0')).toMatchObject({ builderAvailable: true, unavailableReason: null });
    expect(listed.json.versions.find((v: { version: string }) => v.version === '3.3.2.1')).toMatchObject({ builderAvailable: false, unavailableReason: 'no_builder_image' });

    const denied = await postBuild(f, { version: '3.3.2.1', android: '11' });
    expect(denied.status).toBe(409);
    expect(String(denied.headers['content-type'])).toContain('application/problem+json');
    expect(validateProblem(denied.json), schemaErrors(validateProblem)).toBe(true);
    expect(denied.json).toMatchObject({ status: 409, code: 'aaps-version-unavailable', title: 'Conflict' });
    expect(denied.json.type.endsWith('/problems/aaps-version-unavailable')).toBe(true);
    expect(denied.json.detail).toContain('3.3.2.1');
    expect(denied.json.detail).toContain('nie ma obrazu buildera');
    expect(denied.json.detail).toContain('nie zostało dodane do kolejki');
    const again = await postBuild(f, { version: '3.3.2.1', android: '11' });
    expect(again.status).toBe(409);
    expect(await countBuilds(f)).toBe(0);
    expect(jobNames(f)).toEqual([]);
    expect((await aapsDispatcherTick(h.ctx)).started).toBeNull();

    h.aaps.versions.tags = [...h.aaps.versions.tags, { tag: '4.0.0', releasedAt: '2026-11-01T00:00:00Z', note: 'Four' }];
    const refreshed = await h.api('POST', '/v1/me/aaps/versions/refresh', { token: await h.tokenFor(f.accountId) });
    expect(refreshed.status).toBe(200);
    const four = refreshed.json.versions.find((v: { version: string }) => v.version === '4.0.0');
    expect(four).toMatchObject({ builderAvailable: false, unavailableReason: 'no_builder_image' });
    const deniedFour = await postBuild(f, { version: '4.0.0', android: '12+' });
    expect(deniedFour.status).toBe(409);
    expect(deniedFour.json.code).toBe('aaps-version-unavailable');
    expect(await countBuilds(f)).toBe(0);
  });

  it('wpis 4.0 w AAPS_BUILDER_IMAGES wpuszcza 4.0.0 do kolejki (bez twardego kodu wersji)', async () => {
    f = await setup({ AAPS_BUILDER_IMAGES: '3.4=glucohost-apk-builder:aaps-3.4,4.0=glucohost-apk-builder:aaps-4.0' });
    f.h.aaps.versions.tags = [...f.h.aaps.versions.tags, { tag: '4.0.0', releasedAt: '2026-11-01T00:00:00Z', note: 'Four' }];
    const refreshed = await f.h.api('POST', '/v1/me/aaps/versions/refresh', { token: f.token });
    expect(refreshed.json.versions.find((v: { version: string }) => v.version === '4.0.0')).toMatchObject({ builderAvailable: true, unavailableReason: null });
    const ok = await postBuild(f, { version: '4.0.0', android: '12+' });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ version: '4.0.0', status: 'queued', waitReason: null, nextAttemptAt: null, attemptCount: 0 });
    expect(validateBuild(ok.json), schemaErrors(validateBuild)).toBe(true);
    expect(await countBuilds(f)).toBe(1);
  });

  it('kod 75 z pliku statusu hosta → waiting_resources / insufficient_memory; w bazie zostaje queued', async () => {
    f = await setup();
    const { h, token } = f;
    h.aaps.runner.host.behavior = () => 'ram';
    const c = await postBuild(f);
    expect(c.json).toMatchObject({ status: 'queued', waitReason: null, nextAttemptAt: null, attemptCount: 0 });
    const step = async () => { await aapsDispatcherTick(h.ctx); await h.aaps.runner.host.step(); return aapsDispatcherTick(h.ctx); };
    expect((await step()).retried).toEqual([c.json.id]);
    const api = await h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token });
    expect(api.status).toBe(200);
    expect(validateBuild(api.json), schemaErrors(validateBuild)).toBe(true);
    const next = new Date(h.clock.now().getTime() + 5 * 60_000).toISOString();
    expect(api.json).toMatchObject({ status: 'waiting_resources', waitReason: 'insufficient_memory', nextAttemptAt: next, attemptCount: 1 });
    expect(api.json.nextAttemptAt.endsWith('Z')).toBe(true);
    const row = await buildRow(h, c.json.id);
    expect(row).toMatchObject({ status: 'queued', wait_reason: 'insufficient_memory', attempts: 1 });
    const state = await h.api('GET', '/v1/me/aaps', { token });
    expect(state.json.active).toMatchObject({ id: c.json.id, status: 'waiting_resources', waitReason: 'insufficient_memory', attemptCount: 1 });
  });

  it('poza oknem budowania stan to waiting_resources / outside_build_window (host nic nie zapisuje)', async () => {
    f = await setup({}, OUT_WINDOW);
    const c = await postBuild(f);
    expect(validateBuild(c.json), schemaErrors(validateBuild)).toBe(true);
    expect(c.json).toMatchObject({
      status: 'waiting_resources', waitReason: 'outside_build_window', nextAttemptAt: '2026-01-16T01:00:00.000Z', attemptCount: 0,
    });
    expect((await buildRow(f.h, c.json.id)).status).toBe('queued');
    expect(jobNames(f)).toEqual([]);
  });

  it('brak podjęcia zlecenia kończy je błędem dispatch_timeout, nie wraca do kolejki', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ignore';
    const c = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    h.clock.advance(16 * 60_000);
    const tick = await aapsDispatcherTick(h.ctx);
    expect(tick.retried).toEqual([]);
    expect(tick.finished).toContain(c.json.id);
    const api = await h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await h.tokenFor(f.accountId) });
    expect(api.json).toMatchObject({ status: 'error', errorReason: 'dispatch_timeout', waitReason: null, nextAttemptAt: null });
    expect((await buildRow(h, c.json.id)).wait_reason).toBeNull();
  });
});
