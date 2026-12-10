export interface SessionCashier {
  id: string;
  name: string;
}

export interface StoredPosUser {
  id: string;
  name: string;
  email?: string;
  role?: string;
  organizationId?: string | null;
  organizationName?: string;
}

interface StoredCashiers {
  date: string;
  users: SessionCashier[];
}

const STORAGE_KEY = "posTodaysCashiers";

function todayKey() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function readStoredUser(): StoredPosUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem("user");
    if (!raw) return null;
    const user = JSON.parse(raw) as StoredPosUser;
    if (!user?.id) return null;
    return {
      id: user.id,
      name: (user.name || "").trim(),
      email: user.email,
      role: user.role,
      organizationId: user.organizationId,
      organizationName: user.organizationName,
    };
  } catch {
    return null;
  }
}

export function getCurrentCashier(): SessionCashier | null {
  const user = readStoredUser();
  if (!user?.name) return null;
  return { id: user.id, name: user.name };
}

export function getTodaysLoggedInCashiers(): SessionCashier[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredCashiers;
    if (parsed.date !== todayKey() || !Array.isArray(parsed.users)) return [];
    return parsed.users.filter((user) => user?.id && user?.name);
  } catch {
    return [];
  }
}

export function recordLoggedInCashier(user: SessionCashier) {
  if (typeof window === "undefined" || !user.id || !user.name?.trim()) return;
  const users = getTodaysLoggedInCashiers();
  const name = user.name.trim();
  const index = users.findIndex((existing) => existing.id === user.id);
  if (index >= 0) {
    users[index] = { id: user.id, name };
  } else {
    users.push({ id: user.id, name });
  }
  const payload: StoredCashiers = { date: todayKey(), users };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}
