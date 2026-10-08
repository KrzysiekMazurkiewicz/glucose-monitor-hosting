import { MongoClient, type MongoClientOptions } from 'mongodb';
import type { MongoAdmin } from '../ports.js';

/** Opcje klienta administracji: wybór serwera do 5 s i limit bezczynności gniazda (AUD-112), żeby zawieszone Mongo nie trzymało purge w transakcji. */
export const mongoAdminClientOptions = (socketTimeoutMs: number): MongoClientOptions => ({ serverSelectionTimeoutMS: 5000, socketTimeoutMS: socketTimeoutMs });

/**
 * Administracja Mongo: baza + użytkownik z rolą readWrite WYŁĄCZNIE na własną bazę (brak ról clusterowych, brak dostępu do innych baz).
 * Nie była uruchamiana na boxie (brak mongod) – patrz README „Niezweryfikowane”.
 */
export class MongoAdminImpl implements MongoAdmin {
  private client: MongoClient;
  constructor(adminUri: string, socketTimeoutMs = 60_000) {
    this.client = new MongoClient(adminUri, mongoAdminClientOptions(socketTimeoutMs));
  }
  private async admin() {
    await this.client.connect();
    return this.client.db('admin');
  }
  async ensureTenant(i: { db: string; user: string; password: string }) {
    const admin = await this.admin();
    const target = this.client.db(i.db);
    const roles = [{ role: 'readWrite', db: i.db }];
    const existing = await admin.command({ usersInfo: { user: i.user, db: i.db } });
    if (existing.users?.length) await target.command({ updateUser: i.user, pwd: i.password, roles });
    else await target.command({ createUser: i.user, pwd: i.password, roles });
    // Mongo tworzy bazę leniwie – kolekcja-znacznik materializuje bazę, żeby dropTenant/backup miały co widzieć
    await target.collection('_gh_meta').updateOne({ _id: 'tenant' as any }, { $setOnInsert: { createdBy: 'orchestrator' } }, { upsert: true });
  }
  async tenantExists(db: string, user: string) {
    const admin = await this.admin();
    const r = await admin.command({ usersInfo: { user, db } });
    return !!r.users?.length;
  }
  async dropTenant(i: { db: string; user: string }) {
    const admin = await this.admin();
    const target = this.client.db(i.db);
    const r = await admin.command({ usersInfo: { user: i.user, db: i.db } });
    if (r.users?.length) await target.command({ dropUser: i.user });
    await target.dropDatabase();
  }
  async close() {
    await this.client.close();
  }
}
