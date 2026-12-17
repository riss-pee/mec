import type { StorageConsentPreferences } from '../types/legal';

const DEFAULT_CONSENT_PREFS: StorageConsentPreferences = {
  version: '1.0',
  timestamp: '',
  hasConsented: false,
  essential: true,
  functional: true,
  analytics: false,
};

export const CONSENT_STORAGE_KEY = 'zirna_storage_consent_v1';

export type StorageCategory = 'essential' | 'functional' | 'analytics';

export interface StorageInventoryEntry {
  key: string;
  module: string;
  category: StorageCategory;
  purpose: string;
  dataSample: string;
  essential: boolean;
}

export const APP_STORAGE_INVENTORY: readonly StorageInventoryEntry[] = [
  {
    key: 'zirna_storage_consent_v1',
    module: 'Zirna Platform Core',
    category: 'essential',
    purpose: 'Persists your consent choices for browser storage categories.',
    dataSample: 'Consent JSON configuration',
    essential: true,
  },
  {
    key: 'zirna_auth_profile_v1',
    module: 'Authentication & Passport',
    category: 'essential',
    purpose: 'Caches your active authenticated or guest profile metadata locally (never stores PINs).',
    dataSample: 'Sanitized profile JSON',
    essential: true,
  },
  {
    key: 'zirna_active_classroom_session_v1',
    module: 'Classroom Multiplayer',
    category: 'essential',
    purpose: 'Maintains active classroom session context while connected to a host session.',
    dataSample: 'Session reference JSON',
    essential: true,
  },
  {
    key: 'zirna_guest_daily_challenges_v1',
    module: 'Guest Access Quota',
    category: 'essential',
    purpose: 'Tracks daily guest challenge quota.',
    dataSample: 'Daily count JSON',
    essential: true,
  },
  {
    key: 'zirna_admin_settings_v1',
    module: 'Platform Configuration (Dev)',
    category: 'essential',
    purpose: 'Stores local platform configuration settings in dev fallback mode.',
    dataSample: 'Platform settings JSON',
    essential: true,
  },
  {
    key: 'zirna_lang_pref',
    module: 'Zirna Platform Hub',
    category: 'functional',
    purpose: 'Remembers your preferred hub interface language (English or Mizo).',
    dataSample: "'EN' or 'MIZO'",
    essential: false,
  },
  {
    key: 'fraction_game_lang',
    module: 'Fraction Grid Game MIZO',
    category: 'functional',
    purpose: 'Remembers your language choice (English or Mizo) for module labels and audio.',
    dataSample: "'en' or 'mizo'",
    essential: false,
  },
  {
    key: 'fraction_game_score',
    module: 'Fraction Grid Game MIZO',
    category: 'functional',
    purpose: 'Saves your current score during solo challenge mode sessions.',
    dataSample: 'Integer value (e.g., 40)',
    essential: false,
  },
  {
    key: 'fraction_game_streak',
    module: 'Fraction Grid Game MIZO',
    category: 'functional',
    purpose: 'Tracks consecutive correct answers to award bonus multipliers.',
    dataSample: 'Integer value (e.g., 3)',
    essential: false,
  },
  {
    key: 'symmetry_mirror_match_language_v1',
    module: 'Symmetry Mirror Match',
    category: 'functional',
    purpose: 'Stores your preferred interface language for symmetry puzzles.',
    dataSample: "'en' or 'mizo'",
    essential: false,
  },
  {
    key: 'symmetry_mirror_match_stats_v1',
    module: 'Symmetry Mirror Match',
    category: 'functional',
    purpose: 'Records puzzle progress, streaks, completed challenges, and sandbox saves.',
    dataSample: 'Player stats JSON',
    essential: false,
  },
  {
    key: 'zirna_guest_modal_dismissed_v1',
    module: 'Guest Onboarding',
    category: 'functional',
    purpose: 'Remembers if you dismissed the guest sign-up prompt.',
    dataSample: "'true' or 'false'",
    essential: false,
  },
  {
    key: 'zirna_user_achievements_v1',
    module: 'Student Progress (Dev)',
    category: 'functional',
    purpose: 'Caches earned achievement badges in offline development mode.',
    dataSample: 'Achievements array JSON',
    essential: false,
  },
  {
    key: 'zirna_user_activity_log_v1',
    module: 'Student Progress (Dev)',
    category: 'functional',
    purpose: 'Caches recent challenge logs in offline development mode.',
    dataSample: 'Activity array JSON',
    essential: false,
  },
  {
    key: 'zirna_mock_users_db_v1',
    module: 'Local Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development fixture roster.',
    dataSample: 'Dev roster JSON',
    essential: false,
  },
  {
    key: 'zirna_teacher_applications_v1',
    module: 'Local Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development teacher application fixtures.',
    dataSample: 'Dev applications JSON',
    essential: false,
  },
  {
    key: 'zirna_classroom_teams_v1',
    module: 'Local Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development classroom teams cache.',
    dataSample: 'Dev teams JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_users_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development admin directory cache.',
    dataSample: 'Dev users JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_modules_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development module config cache.',
    dataSample: 'Dev modules JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_classrooms_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development classroom cache.',
    dataSample: 'Dev classrooms JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_sessions_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development live session cache.',
    dataSample: 'Dev sessions JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_pathways_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development pathway cache.',
    dataSample: 'Dev pathways JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_privacy_requests_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development privacy request cache.',
    dataSample: 'Dev privacy requests JSON',
    essential: false,
  },
  {
    key: 'zirna_admin_audit_logs_v1',
    module: 'Admin Dev Sandbox',
    category: 'functional',
    purpose: 'Offline development audit log cache.',
    dataSample: 'Dev audit log JSON',
    essential: false,
  },
] as const;

export const KNOWN_LOCAL_STORAGE_KEYS = APP_STORAGE_INVENTORY;

const LEGACY_APP_KEYS = ['symmetry_match_lang', 'symmetry_match_stars'];
const APP_KEY_PREFIXES = ['zirna_', 'fraction_game_', 'symmetry_mirror_match_', 'symmetry_match_'];

function getStorageSafe(explicitStorage?: Storage): Storage | null {
  if (explicitStorage) return explicitStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    return null;
  }
  return null;
}

function isOwnedStorageKey(key: string): boolean {
  if (APP_STORAGE_INVENTORY.some((item) => item.key === key)) return true;
  if (LEGACY_APP_KEYS.includes(key)) return true;
  return APP_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function getStoredConsent(explicitStorage?: Storage): StorageConsentPreferences | null {
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return null;
  try {
    const raw = storage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    console.warn('Failed to parse storage consent from localStorage:', err);
    return null;
  }
}

export function isStorageCategoryAllowed(
  category: StorageCategory,
  explicitStorage?: Storage
): boolean {
  if (category === 'essential') return true;
  const consent = getStoredConsent(explicitStorage);
  if (!consent || !consent.hasConsented) return false;
  return category === 'functional' ? Boolean(consent.functional) : Boolean(consent.analytics);
}

export function readConsentedStorage(
  key: string,
  category: StorageCategory = 'functional',
  explicitStorage?: Storage
): string | null {
  if (!isStorageCategoryAllowed(category, explicitStorage)) {
    return null;
  }
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeConsentedStorage(
  key: string,
  value: string,
  category: StorageCategory = 'functional',
  explicitStorage?: Storage
): boolean {
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return false;

  if (!isStorageCategoryAllowed(category, storage)) {
    try {
      if (storage.getItem(key) !== null) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore cleanup failures
    }
    return false;
  }

  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeConsentedStorage(key: string, explicitStorage?: Storage): void {
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal issues
  }
}

export function purgeDisallowedStorage(
  preferences?: StorageConsentPreferences | null,
  explicitStorage?: Storage
): string[] {
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return [];

  const removed: string[] = [];
  const effective = preferences === undefined ? getStoredConsent(storage) : preferences;

  for (const item of APP_STORAGE_INVENTORY) {
    if (item.essential || item.category === 'essential') continue;
    const allowed =
      Boolean(effective?.hasConsented) &&
      (item.category === 'functional' ? Boolean(effective?.functional) : Boolean(effective?.analytics));
    if (!allowed) {
      try {
        if (storage.getItem(item.key) !== null) {
          storage.removeItem(item.key);
          removed.push(item.key);
        }
      } catch {
        // Ignore
      }
    }
  }

  for (const legacyKey of LEGACY_APP_KEYS) {
    try {
      if (storage.getItem(legacyKey) !== null) {
        storage.removeItem(legacyKey);
        removed.push(legacyKey);
      }
    } catch {
      // Ignore
    }
  }

  return removed;
}

export function saveConsent(
  preferences: Partial<StorageConsentPreferences>,
  explicitStorage?: Storage
): StorageConsentPreferences {
  const storage = getStorageSafe(explicitStorage);
  const current = getStoredConsent(storage || undefined) || DEFAULT_CONSENT_PREFS;
  const updated: StorageConsentPreferences = {
    ...current,
    ...preferences,
    essential: true,
    hasConsented: true,
    timestamp: new Date().toISOString(),
  };

  try {
    storage?.setItem(CONSENT_STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.error('Failed to save storage consent to localStorage:', err);
  }

  purgeDisallowedStorage(updated, storage || undefined);
  return updated;
}

export function resetConsent(explicitStorage?: Storage): void {
  const storage = getStorageSafe(explicitStorage);
  try {
    storage?.removeItem(CONSENT_STORAGE_KEY);
  } catch (err) {
    console.warn('Failed to reset consent:', err);
  }
  purgeDisallowedStorage(null, storage || undefined);
}

export interface StoredDataItem {
  key: string;
  module: string;
  category: string;
  purpose: string;
  value: string | null;
  sizeBytes: number;
}

export function inspectAllStoredData(explicitStorage?: Storage): StoredDataItem[] {
  const storage = getStorageSafe(explicitStorage);
  const items: StoredDataItem[] = [];
  const seenKeys = new Set<string>();

  APP_STORAGE_INVENTORY.forEach((info) => {
    seenKeys.add(info.key);
    try {
      const val = storage ? storage.getItem(info.key) : null;
      items.push({
        key: info.key,
        module: info.module,
        category: info.category,
        purpose: info.purpose,
        value: val,
        sizeBytes: val ? new Blob([val]).size : 0,
      });
    } catch {
      items.push({
        key: info.key,
        module: info.module,
        category: info.category,
        purpose: info.purpose,
        value: null,
        sizeBytes: 0,
      });
    }
  });

  if (storage) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && !seenKeys.has(key) && isOwnedStorageKey(key)) {
        const val = storage.getItem(key);
        items.push({
          key,
          module: 'Zirna Application Storage',
          category: 'functional',
          purpose: 'Application-owned local browser storage entry.',
          value: val,
          sizeBytes: val ? new Blob([val]).size : 0,
        });
      }
    }
  }

  return items;
}

export function clearAllZirnaLocalData(
  explicitStorage?: Storage,
  options: { includeConsent?: boolean } = { includeConsent: true }
): { clearedKeys: string[]; totalKeys: number } {
  const storage = getStorageSafe(explicitStorage);
  if (!storage) return { clearedKeys: [], totalKeys: 0 };

  const clearedKeys: string[] = [];
  const keysToInspect: string[] = [];

  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && isOwnedStorageKey(key)) {
      keysToInspect.push(key);
    }
  }

  for (const info of APP_STORAGE_INVENTORY) {
    if (!keysToInspect.includes(info.key)) keysToInspect.push(info.key);
  }
  for (const legacyKey of LEGACY_APP_KEYS) {
    if (!keysToInspect.includes(legacyKey)) keysToInspect.push(legacyKey);
  }

  for (const key of keysToInspect) {
    if (options.includeConsent === false && key === CONSENT_STORAGE_KEY) {
      continue;
    }
    try {
      if (storage.getItem(key) !== null) {
        storage.removeItem(key);
        clearedKeys.push(key);
      }
    } catch (err) {
      console.warn(`Could not remove ${key}:`, err);
    }
  }

  return {
    clearedKeys,
    totalKeys: clearedKeys.length,
  };
}

export function exportLocalDataAsJson(explicitStorage?: Storage): string {
  const storage = getStorageSafe(explicitStorage);
  const items: Record<string, string | null> = {};
  const inventorySnapshot = inspectAllStoredData(storage || undefined);

  for (const entry of inventorySnapshot) {
    items[entry.key] = entry.value;
  }

  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      platform: 'ZIRNA STEM STUDIO',
      version: '2.0.0',
      description: 'Complete application-owned browser storage snapshot for Zirna STEM Studio',
      items,
      inventory: inventorySnapshot.map(({ key, module, category, sizeBytes }) => ({
        key,
        module,
        category,
        present: items[key] !== null,
        sizeBytes,
      })),
    },
    null,
    2
  );
}
