import { User } from '../types';

const USER_PREFIX = 'crm_current_user_';
const DATE_PREFIX = 'crm_session_date_';

/**
 * Returns the local calendar date key in YYYY-MM-DD format.
 * Used so logged-in sessions persist across page refreshes and app restarts
 * all day long, and expire automatically right at 00:00 (midnight) local time.
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns milliseconds remaining until the next local midnight (00:00:00.500).
 */
export function getMsUntilNextMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    500
  );
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

/**
 * Persists the logged-in user and today's date stamp under all provided company keys.
 */
export function saveDailySession(keys: string[], user: User, dateKey: string = getLocalDateKey()): void {
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
  const serialized = JSON.stringify(user);
  try {
    uniqueKeys.forEach((key) => {
      localStorage.setItem(`${USER_PREFIX}${key}`, serialized);
      localStorage.setItem(`${DATE_PREFIX}${key}`, dateKey);
    });
  } catch (e) {
    console.warn('Erro ao salvar sessão diária:', e);
  }
}

/**
 * Clears the stored session and date stamp for all provided company keys.
 */
export function clearDailySession(keys: string[]): void {
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
  try {
    uniqueKeys.forEach((key) => {
      localStorage.removeItem(`${USER_PREFIX}${key}`);
      localStorage.removeItem(`${DATE_PREFIX}${key}`);
    });
  } catch (e) {}
}

/**
 * Loads a valid session ONLY if its saved date matches today (local time).
 * If a session exists from a previous day (past 00:00), it is automatically cleared.
 */
export function loadDailySession(keys: string[]): { user: User; sessionDate: string } | null {
  const today = getLocalDateKey();
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
  let foundExpired = false;

  for (const key of uniqueKeys) {
    try {
      const rawUser = localStorage.getItem(`${USER_PREFIX}${key}`);
      if (!rawUser) continue;

      const savedDate = localStorage.getItem(`${DATE_PREFIX}${key}`);
      if (savedDate === today) {
        const parsed = JSON.parse(rawUser) as User;
        if (parsed && parsed.id && parsed.role) {
          return { user: parsed, sessionDate: today };
        }
      } else {
        foundExpired = true;
      }
    } catch (e) {
      foundExpired = true;
    }
  }

  if (foundExpired) {
    clearDailySession(uniqueKeys);
  }

  return null;
}

/**
 * Checks if a saved session date stamp is still valid for today (local time).
 */
export function isSessionDateValid(sessionDate: string | null | undefined): boolean {
  if (!sessionDate) return false;
  return sessionDate === getLocalDateKey();
}
