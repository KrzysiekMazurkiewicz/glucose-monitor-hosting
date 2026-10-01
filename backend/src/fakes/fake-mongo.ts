import type { MongoAdmin } from '../ports.js';
import { FailureInjector } from './failures.js';

export interface FakeTenant {
  db: string;
  user: string;
  password: string;
  roles: Array<{ role: string; db: string }>;
}

export class FakeMongoAdmin implements MongoAdmin {
  readonly failures = new FailureInjector();
  tenants = new Map<string, FakeTenant>(); // klucz: db
  createCalls = 0;
  dropped: string[] = [];

  async ensureTenant(i: { db: string; user: string; password: string }): Promise<void> {
    this.failures.check('ensureTenant');
    const ex = this.tenants.get(i.db);
    if (ex) {
      ex.password = i.password;
      return;
    }
    this.createCalls++;
    this.tenants.set(i.db, { db: i.db, user: i.user, password: i.password, roles: [{ role: 'readWrite', db: i.db }] });
  }
  async tenantExists(db: string, user: string) {
    const t = this.tenants.get(db);
    return !!t && t.user === user;
  }
  async dropTenant(i: { db: string; user: string }): Promise<void> {
    this.failures.check('dropTenant');
    if (this.tenants.delete(i.db)) this.dropped.push(i.db);
  }
}
