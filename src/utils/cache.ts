/* istanbul ignore file */
import fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
// eslint-disable-next-line import/no-named-as-default
import KeyvSqlite from '@keyv/sqlite';
import { KeyvCacheableMemory } from 'cacheable';
import { glob } from 'glob';
import { KeyvStoreAdapter } from 'keyv';
import * as sqlite3 from 'sqlite3';
import winston from 'winston';
import { envGet, envIsTest } from './env';

const getCacheDir = (): string => envGet('CACHE_DIR') ?? os.tmpdir();

const scheduleKeyvSqliteCleanup = (keyvSqlite: KeyvSqlite): void => {
  const filename = keyvSqlite.opts.db;
  if (envIsTest() || !filename || !fs.existsSync(filename)) {
    return;
  }

  setInterval(() => {
    const db = new sqlite3.Database(filename);

    db.serialize(() => {
      db.run('DELETE FROM keyv WHERE json_extract(value, \'$.expires\') <= (strftime(\'%s\', \'now\') * 1000)', () => {
        db.close();
      });
    });
  }, 60 * 60 * 1000); // every hour
};

export const createKeyvSqlite = (name: string): KeyvStoreAdapter => {
  const cacheDir = getCacheDir();

  if (envIsTest() || !cacheDir) {
    return new KeyvCacheableMemory();
  }

  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  const dbPath = path.resolve(cacheDir, `webstreamr-mbg-${name}.sqlite`);
  // SQLite URLs require forward slashes
  const sqliteUrl = `sqlite://${dbPath.replace(/\\/g, '/')}`;
  const keyvSqlite = new KeyvSqlite(sqliteUrl);

  scheduleKeyvSqliteCleanup(keyvSqlite);

  return keyvSqlite;
};

export const clearCache = async (logger: winston.Logger): Promise<void> => {
  const cacheDir = getCacheDir();
  if (!fs.existsSync(cacheDir)) {
    return;
  }

  const pattern = `${cacheDir.replace(/\\/g, '/')}/webstreamr-mbg*`;
  for (const file of await glob(pattern)) {
    logger.info(`Delete cache file ${file}`);
    try {
      fs.rmSync(file, { force: true });
    } catch (err) {
      logger.warn(`Failed to delete cache file ${file}: ${err}`);
    }
  }
};
