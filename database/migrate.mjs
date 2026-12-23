import { getDb, getDbPath } from '../runtime/core.mjs';

console.log(`TalentLens AI — Migrating SQLite database at: ${getDbPath()}`);
getDb();
console.log('Migration and default seed verified successfully.');
