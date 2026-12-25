/** Welcome dialog on Home before the project starts (RL-66): the "shown" mark lives in the browser, one per user. */
export const welcomeStorageKey = (userId: string): string => `rl:welcome-seen:${userId}`

/** The dialog opens by itself unless this user's mark is there. The stored value is untrusted: only the exact mark counts. A missing, blocked or throwing storage opens it. */
export function shouldOpenWelcome(getStorage: () => Pick<Storage, "getItem"> | null | undefined, userId: string): boolean {
  try {
    const raw = getStorage()?.getItem(welcomeStorageKey(userId))
    return raw !== "1"
  } catch {
    return true
  }
}

/** Writes the mark; false when the storage is missing or refuses. */
export function markWelcomeSeen(getStorage: () => Pick<Storage, "setItem"> | null | undefined, userId: string): boolean {
  try {
    const storage = getStorage()
    if (!storage) return false
    storage.setItem(welcomeStorageKey(userId), "1")
    return true
  } catch {
    return false
  }
}
