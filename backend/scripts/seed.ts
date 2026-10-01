import { createPool } from '../src/db.js';
import { seedPlans } from '../src/seed.js';
const db = createPool(process.env.DATABASE_URL!, 2);
await seedPlans(db);
console.log('plans seeded');
await db.end();
