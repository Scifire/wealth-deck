/**
 * Takes one backup right now, with the same settings as the nightly run (#55):
 *
 *   docker exec -u node wealth-deck node src/backup/cli.js
 *
 * Useful before an update or to test the backup folder. Runs as the node user so
 * the file belongs to the same user as the nightly backups.
 */
import { DatabaseSync } from 'node:sqlite';
import { logger } from '../logger.js';
import { readBackupConfig, runBackup } from './backup-service.js';

const dbPath = process.env.DB_PATH || './data/wealth-deck.db';
const config = readBackupConfig(process.env, { dbPath });
for (const problem of config.problems) logger.warn(problem);

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const result = await runBackup(db, { dir: config.dir, retentionDays: config.retentionDays, log: logger });
  logger.info('Backup written', {
    file: result.file,
    sizeKb: Math.round(result.bytes / 1024),
    durationMs: result.durationMs,
    deleted: result.deleted.length || undefined
  });
} catch (err) {
  logger.error('Backup failed', { dir: config.dir, err });
  process.exitCode = 1;
} finally {
  db.close();
}
