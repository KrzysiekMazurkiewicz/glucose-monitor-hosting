import { createPool, migrate } from '../src/db.js';
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const db = createPool(url, 2);
console.log('applied:', await migrate(db));
await db.end();
