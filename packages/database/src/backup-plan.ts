export const BACKUP_RETENTION = {
  daily: 7,
  weekly: 4,
  monthly: 3,
} as const;

/** Technical recommendation only. Not an approved retention period and not applied unless selected. */
export const RECOMMENDED_BACKUP_RETENTION = {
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

export type BackupClass = keyof typeof BACKUP_RETENTION;

export type BackupRecord = {
  id: string;
  createdAt: string;
  backupClass: BackupClass;
};

export function backupClassFor(date: Date): BackupClass {
  if (date.getUTCDate() === 1) {
    return 'monthly';
  }
  if (date.getUTCDay() === 0) {
    return 'weekly';
  }
  return 'daily';
}

export function selectBackupsToDelete(
  records: BackupRecord[],
  retention: { daily: number; weekly: number; monthly: number } = BACKUP_RETENTION,
): string[] {
  const drop: string[] = [];
  for (const backupClass of ['daily', 'weekly', 'monthly'] as const) {
    const group = records
      .filter((record) => record.backupClass === backupClass)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    drop.push(...group.slice(retention[backupClass]).map((record) => record.id));
  }
  return drop;
}
