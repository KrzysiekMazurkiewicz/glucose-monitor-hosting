/**
 * Defekty zgłoszone po #212. Każdy test sprawdza zachowanie po poprawce
 * (przed nią był czerwony): obraz w pliku zlecenia, timeout podjęcia, nazwy statusów,
 * 409 przy wyłączonym builderze, attemptCount, nextAttemptAt oraz builderAvailable.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Ajv } from 'ajv';
import { parse } from 'yaml';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { buildRow, makeAdmin, OUT_WINDOW, postBuild, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8')) as {
  components: { schemas: Record<string, any> };
  paths: Record<string, any>;
};
const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false, allowUnionTypes: true });
ajv.addSchema({ $id: 'gh-spec', components: spec.components });
const validateBuild = ajv.compile({ $ref: 'gh-spec#/components/schemas/AapsBuild' });
const validateVersions = ajv.compile({ $ref: 'gh-spec#/components/schemas/AapsVersions' });
const validateProblem = ajv.compile({ $ref: 'gh-spec#/components/schemas/Problem' });
const validateState = ajv.compile({ $ref: 'gh-spec#/components/schemas/AapsState' });
const schemaErrors = (v: { errors?: { instancePath?: string; message?: string }[] | null }) =>
  (v.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`).join('; ');

const CANONICAL_STATUS = ['queued', 'building', 'done', 'error', 'canceled', 'waiting_resources'];
const IMAGE_34 = 'glucohost-apk-builder:aaps-3.4';
const IMAGE_40 = 'glucohost-apk-builder:aaps-4.0';

const jobFile = (fx: AapsFixture, id: string) => join(fx.h.aaps.vault.root, 'jobs', `${id}.json`);
const readJob = (fx: AapsFixture, id: string) => JSON.parse(readFileSync(jobFile(fx, id), 'utf8')) as { image?: string; tag?: string; repo?: string; build_id?: string; account_id?: string };

async function ramStep(h: AapsFixture['h']) {
  await aapsDispatcherTick(h.ctx);
  await h.aaps.runner.host.step();
  return aapsDispatcherTick(h.ctx);
}

describe('poprawki QA po #212', () => {
  it('plik zlecenia niesie image; bez rozwiązanego obrazu dyspozytor nie zapisuje pliku; kod 78 → errorReason builder_image_not_allowed bez ponowienia', async () => {
    expect(spec.components.schemas.AapsBuild.required).toContain('errorReason');
    expect(spec.components.schemas.AapsBuild.properties.errorReason.enum).toEqual(['builder_image_not_allowed', 'dispatch_timeout', null]);

    f = await setup({ AAPS_BUILDER_IMAGES: `3.4=${IMAGE_34},4.0=${IMAGE_40}` });
    const { h } = f;
    h.aaps.versions.tags = [...h.aaps.versions.tags, { tag: '4.0.0', releasedAt: '2026-11-01T00:00:00Z', note: 'Four' }];
    const refreshed = await h.api('POST', '/v1/me/aaps/versions/refresh', { token: f.token });
    expect(refreshed.status).toBe(200);

    const created = await postBuild(f, { version: '4.0.0', android: '12+' });
    expect(created.status).toBe(201);
    expect(created.json.errorReason).toBeNull();
    await aapsDispatcherTick(h.ctx);
    const job = readJob(f, created.json.id);
    expect(job).toMatchObject({ build_id: created.json.id, account_id: f.accountId, tag: '4.0.0', repo: 'nightscout/AndroidAPS', image: IMAGE_40 });
    expect(job.image).toBe(IMAGE_40);

    const attemptsBefore = (await buildRow(h, created.json.id)).attempts as number;
    await h.aaps.vault.atomicWrite(h.aaps.vault.jobPath(created.json.id, 'status'), 'failed 78\n');
    const rejected = await aapsDispatcherTick(h.ctx);
    expect(rejected.retried).not.toContain(created.json.id);
    expect(rejected.finished).toContain(created.json.id);
    expect(await buildRow(h, created.json.id)).toMatchObject({ status: 'error', error_code: 'builder_image_not_allowed', attempts: attemptsBefore });
    const token = await h.tokenFor(f.accountId);
    const denied = await h.api('GET', `/v1/me/aaps/builds/${created.json.id}`, { token });
    expect(denied.json).toMatchObject({ status: 'error', errorReason: 'builder_image_not_allowed', error: { code: 'builder_image_not_allowed' } });
    expect(validateBuild(denied.json), schemaErrors(validateBuild)).toBe(true);
    const state = await h.api('GET', '/v1/me/aaps', { token });
    expect(validateState(state.json), schemaErrors(validateState)).toBe(true);
    expect(state.json.last).toMatchObject({ id: created.json.id, errorReason: 'builder_image_not_allowed' });

    const queued = await postBuild(f, { version: '3.4.2.0' });
    expect(queued.status).toBe(201);
    h.ctx.config.aaps.builderImages = [];
    const missed = await aapsDispatcherTick(h.ctx);
    expect(missed.started).toBeNull();
    expect(missed.finished).toContain(queued.json.id);
    expect(existsSync(jobFile(f, queued.json.id))).toBe(false);
    const row = await buildRow(h, queued.json.id);
    expect(row).toMatchObject({ status: 'error', error_code: 'builder_image_missing' });
    const api = await h.api('GET', `/v1/me/aaps/builds/${queued.json.id}`, { token: await h.tokenFor(f.accountId) });
    expect(api.json).toMatchObject({ status: 'error', errorReason: null });
    expect(api.json.error.code).toBe('builder_image_missing');
  });

  it('host, który nie podjął zlecenia w czasie, kończy je statusem error i errorReason dispatch_timeout', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ignore';
    const created = await postBuild(f);
    await aapsDispatcherTick(h.ctx);
    expect((await buildRow(h, created.json.id)).status).toBe('building');
    h.clock.advance(16 * 60_000);
    const tick = await aapsDispatcherTick(h.ctx);
    expect(tick.retried).toEqual([]);
    expect(tick.finished).toContain(created.json.id);
    expect(await h.aaps.vault.jobExists(created.json.id)).toBe(false);
    expect(await buildRow(h, created.json.id)).toMatchObject({ status: 'error', error_code: 'dispatch_timeout' });
    const token = await h.tokenFor(f.accountId);
    const api = await h.api('GET', `/v1/me/aaps/builds/${created.json.id}`, { token });
    expect(api.json).toMatchObject({ status: 'error', errorReason: 'dispatch_timeout', error: { code: 'dispatch_timeout' } });
    expect(validateBuild(api.json), schemaErrors(validateBuild)).toBe(true);
    const state = await h.api('GET', '/v1/me/aaps', { token });
    expect(state.json.last).toMatchObject({ id: created.json.id, status: 'error', errorReason: 'dispatch_timeout' });
    expect(state.json.active).toBeNull();
  });

  it('nazwy statusów buildu to queued, waiting_resources, building, done, error, canceled — nie running, succeeded, failed', () => {
    const enums = [
      spec.components.schemas.AapsBuild.properties.status.enum,
      spec.components.schemas.AdminBuilds.properties.recent.items.properties.status.enum,
      spec.components.schemas.AdminBuildDetail.properties.status.enum,
    ];
    for (const list of enums) expect([...list]).toEqual(CANONICAL_STATUS);
    const joined = enums.map((list: string[]) => list.join(',')).join('|');
    expect(joined).not.toContain('running');
    expect(joined).not.toContain('succeeded');
    expect(joined).not.toContain('failed');
    const md = readFileSync(new URL('../../../app/src/api/AAPS-API.md', import.meta.url), 'utf8');
    expect(md).toContain("status: 'queued' | 'waiting_resources' | 'building' | 'done' | 'error' | 'canceled'");
  });

  it('POST /v1/me/aaps/builds przy niedostępnym builderze zwraca 409 problem+json aaps-builder-unavailable', async () => {
    expect(spec.paths['/v1/me/aaps/builds'].post.description).toContain('aaps-builder-unavailable');
    expect(spec.paths['/v1/me/aaps/builds'].post.description).not.toContain('503 `builder_unavailable` TYLKO gdy builder');

    f = await setup();
    f.h.aaps.runner.available = async () => ({ ok: false, reason: 'vault not writable: EACCES' });
    const denied = await postBuild(f);
    expect(denied.status).toBe(409);
    expect(String(denied.headers['content-type'])).toContain('application/problem+json');
    expect(validateProblem(denied.json), schemaErrors(validateProblem)).toBe(true);
    expect(denied.json.code).toBe('aaps-builder-unavailable');
    expect(denied.json.type.endsWith('/problems/aaps-builder-unavailable')).toBe(true);
    expect(denied.json.detail).toBe('Serwer budowania aplikacji AAPS jest chwilowo niedostępny.');
    expect(JSON.stringify(denied.json)).not.toContain('EACCES');
    const key = await f.h.api('POST', '/v1/me/aaps/keys', { token: f.token, body: { subscriptionId: f.subscriptionId, name: 'x', password: 'korzystne-haslo-123' } });
    expect(key.status).toBe(503);
    expect(key.json.code).toBe('builder_unavailable');
    await f.h.close();
    f = undefined;

    const { createHarness } = await import('../helpers/harness.js');
    const hh = await createHarness({ env: { AAPS_BUILDER_ENABLED: 'false' } });
    try {
      const u = await hh.signup();
      const { freeOrder } = await import('../helpers/aaps.js');
      const sub = await freeOrder(hh, u.token);
      const body = {
        subscriptionId: sub, version: '3.4.2.0', variant: 'full', android: '12+',
        keyId: '00000000-0000-4000-8000-000000000001',
        consents: { version: '2026-10', accepted: [true, true, true] }, notify: false,
      };
      const off = await hh.api('POST', '/v1/me/aaps/builds', { token: u.token, headers: { 'idempotency-key': 'builder-off-1' }, body });
      expect(off.status).toBe(409);
      expect(String(off.headers['content-type'])).toContain('application/problem+json');
      expect(off.json.code).toBe('aaps-builder-unavailable');
      expect(off.json.type.endsWith('/problems/aaps-builder-unavailable')).toBe(true);
      expect(off.json.detail).toBe('Budowanie aplikacji AAPS jest wyłączone.');
    } finally { await hh.close(); }
  });

  it('attemptCount rośnie także przy próbie, która wyczerpuje AAPS_RETRY_MAX (1, 2, 3, nie 1, 2, 2)', async () => {
    f = await setup({ AAPS_RETRY_MAX: '2' });
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ram';
    const created = await postBuild(f);
    const counts: number[] = [];
    for (let i = 0; i < 3; i++) {
      await ramStep(h);
      const api = await h.api('GET', `/v1/me/aaps/builds/${created.json.id}`, { token: await h.tokenFor(f.accountId) });
      counts.push(api.json.attemptCount);
      expect(api.json.errorReason).toBeNull();
      if (i < 2) h.clock.advance(60 * 60_000);
    }
    expect(counts).toEqual([1, 2, 3]);
    expect(await buildRow(h, created.json.id)).toMatchObject({ status: 'error', error_code: 'aaps_builder_busy', attempts: 3 });
  });

  it('po kodzie 75 poza oknem nextAttemptAt to max(not_before, najbliższe otwarcie okna)', async () => {
    // 04:40 czasu Warszawy, backoff 30 min → not_before 05:10, a okno 02:00–05:00 otwiera się dopiero następnego dnia o 02:00.
    f = await setup({ AAPS_RETRY_BASE_MINUTES: '30' }, '2026-01-15T03:40:00.000Z');
    const { h } = f;
    h.aaps.runner.host.behavior = () => 'ram';
    const created = await postBuild(f);
    expect((await ramStep(h)).retried).toEqual([created.json.id]);
    const api = await h.api('GET', `/v1/me/aaps/builds/${created.json.id}`, { token: f.token });
    expect(api.json).toMatchObject({ status: 'waiting_resources', waitReason: 'insufficient_memory', nextAttemptAt: '2026-01-16T01:00:00.000Z' });
    expect(Date.parse(api.json.nextAttemptAt)).toBeGreaterThan(Date.parse('2026-01-15T04:10:00.000Z'));
    const row = await buildRow(h, created.json.id);
    expect(row.not_before.toISOString()).toBe('2026-01-15T04:10:00.000Z');
  });

  it('builderAvailable jest wymagane przy każdej wersji, także 4.0.0, i nie jest pomijane gdy false', async () => {
    expect(spec.components.schemas.AapsVersion.required).toEqual(expect.arrayContaining(['builderAvailable']));
    expect(spec.components.schemas.AapsVersion.properties.builderAvailable.type).toBe('boolean');

    f = await setup();
    f.h.aaps.versions.tags = [...f.h.aaps.versions.tags, { tag: '4.0.0', releasedAt: '2026-11-01T00:00:00Z', note: 'Four' }];
    const listed = await f.h.api('GET', '/v1/me/aaps/versions', { token: f.token });
    expect(listed.status).toBe(200);
    const refreshed = await f.h.api('POST', '/v1/me/aaps/versions/refresh', { token: f.token });
    expect(refreshed.status).toBe(200);
    expect(validateVersions(refreshed.json), schemaErrors(validateVersions)).toBe(true);
    const versions = refreshed.json.versions as { version: string; builderAvailable?: boolean }[];
    expect(versions.map((v) => v.version)).toContain('4.0.0');
    for (const v of versions) {
      expect(Object.prototype.hasOwnProperty.call(v, 'builderAvailable'), v.version).toBe(true);
      expect(typeof v.builderAvailable, v.version).toBe('boolean');
    }
    const four = versions.find((v) => v.version === '4.0.0');
    expect(four?.builderAvailable).toBe(false);
    expect(JSON.stringify(four)).toContain('"builderAvailable":false');
    expect(listed.json.versions.every((v: { builderAvailable?: boolean }) => typeof v.builderAvailable === 'boolean')).toBe(true);
  });

  it('GET /v1/admin/aaps/builds używa tego samego mapowania co /v1/me/aaps (queued z powodem → waiting_resources)', async () => {
    expect(spec.components.schemas.AdminBuilds.properties.recent.items.properties.status.enum).toContain('waiting_resources');
    expect(spec.components.schemas.AdminBuilds.properties.recent.items.required).toEqual(
      expect.arrayContaining(['waitReason', 'nextAttemptAt', 'attemptCount', 'errorReason']),
    );

    f = await setup({}, OUT_WINDOW);
    const created = await postBuild(f);
    expect(created.json.status).toBe('waiting_resources');
    const me = await f.h.api('GET', `/v1/me/aaps/builds/${created.json.id}`, { token: f.token });
    const admin = await makeAdmin(f.h);
    const list = await f.h.api('GET', '/v1/admin/aaps/builds', { token: admin.token });
    expect(list.status).toBe(200);
    const item = list.json.recent.find((r: { id: string }) => r.id === created.json.id);
    expect(item).toMatchObject({
      status: me.json.status,
      waitReason: me.json.waitReason,
      nextAttemptAt: me.json.nextAttemptAt,
      attemptCount: me.json.attemptCount,
      errorReason: me.json.errorReason,
    });
    expect(item).toMatchObject({
      status: 'waiting_resources', waitReason: 'outside_build_window', nextAttemptAt: '2026-01-16T01:00:00.000Z', attemptCount: 0, errorReason: null,
    });
    expect((await buildRow(f.h, created.json.id)).status).toBe('queued');
  });
});
