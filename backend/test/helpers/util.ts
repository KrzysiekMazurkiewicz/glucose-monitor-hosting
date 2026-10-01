import type { Harness } from './harness.js';
export async function decryptAll(h: Harness, instanceId: string) {
  const r = (await h.ctx.db.query('SELECT api_secret_enc, mongo_password_enc FROM instances WHERE id=$1', [instanceId])).rows[0];
  return {
    apiSecret: r.api_secret_enc ? h.ctx.secretBox.decrypt(r.api_secret_enc, `instances.api_secret:${instanceId}`) : null,
    mongoPassword: r.mongo_password_enc ? h.ctx.secretBox.decrypt(r.mongo_password_enc, `instances.mongo_password:${instanceId}`) : null,
  };
}
