export const BACKUP_RETENTION = {
  daily: 7,
  weekly: 4,
  monthly: 3,
} as const;

/** Technical recommendation only. Not an approved retention period and not applied unless selected. */
export const RECOMMENDED_BACKUP_RETENTION = {
  hourly: 24,
  daily: 14,
  weekly: 8,
  monthly: 12,
} as const;

export function backupPruneEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BACKUP_PRUNE_ENABLED === 'true';
}

export function retentionForProfile(
  profile: string | undefined,
): typeof BACKUP_RETENTION | typeof RECOMMENDED_BACKUP_RETENTION {
  return profile === 'recommended' ? RECOMMENDED_BACKUP_RETENTION : BACKUP_RETENTION;
}

export type BackupClass = 'hourly' | 'daily' | 'weekly' | 'monthly';

export type BackupRecord = {
  id: string;
  createdAt: string;
  backupClass: BackupClass;
};

export function backupClassFor(date: Date, mode: 'calendar' | 'hourly' = 'calendar'): BackupClass {
  if (mode === 'hourly') {
    return 'hourly';
  }
  if (date.getUTCDate() === 1) {
    return 'monthly';
  }
  if (date.getUTCDay() === 0) {
    return 'weekly';
  }
  return 'daily';
}

export function assertBackupCapacity(availableBytes: number, requiredBytes: number): void {
  if (!Number.isFinite(availableBytes) || !Number.isFinite(requiredBytes) || requiredBytes < 0) {
    throw new Error('Backup capacity check received an invalid size');
  }
  if (availableBytes < requiredBytes) {
    throw new Error('Not enough free space for the backup');
  }
}

export function isBackupStale(
  newestCreatedAt: string | null,
  now: Date,
  maxAgeMs: number,
): boolean {
  if (!newestCreatedAt) {
    return true;
  }
  const created = Date.parse(newestCreatedAt);
  if (Number.isNaN(created)) {
    return true;
  }
  return now.getTime() - created > maxAgeMs;
}

export function selectBackupsToDelete(
  records: BackupRecord[],
  retention: { hourly?: number; daily: number; weekly: number; monthly: number } = BACKUP_RETENTION,
): string[] {
  const drop: string[] = [];
  for (const backupClass of ['hourly', 'daily', 'weekly', 'monthly'] as const) {
    const keep = retention[backupClass];
    if (keep === undefined) {
      continue;
    }
    const group = records
      .filter((record) => record.backupClass === backupClass)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    drop.push(...group.slice(retention[backupClass]).map((record) => record.id));
  }
  return drop;
}
