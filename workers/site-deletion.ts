/**
 * Emptying the storage of a site's collaboration object once the site is
 * deleted.
 *
 * The object's storage is the only copy of an edit until the next save, so two
 * things must hold before it is emptied: the application sent a signed notice
 * that this site was deleted, and the database counts no `projects` row for it.
 * A missing row alone is never enough, because a database restored to an
 * earlier date, or the wrong database, has no row for sites that exist. A read
 * that fails, or that answers anything but a count, empties nothing.
 *
 * The notice is recorded under one storage key, with an alarm, before the row is
 * counted, so an alarm completes a notice that was interrupted or refused. An
 * alarm that finds no record deletes nothing and reads nothing from the
 * database. Every attempt counts the row again, and a row that is present
 * removes the record.
 *
 * Once a noticed site's row is found absent, this instance's storage is closed
 * to everything but the deletion: `StorageDeletion.closed` is what its storage
 * accessor asks before it hands the storage out. Work begun earlier therefore
 * has its next write refused rather than leaving a key in storage that was just
 * emptied. If a retry finds the row present, the object restarts and serves the
 * site from what storage holds. A later instance has no such memory, and
 * `siteExists` is what keeps it from naming the site in empty storage.
 *
 * @version v1.6.0-beta
 */

/** The storage key that records a notice still to be completed: the project id. */
const NOTICE_KEY = "deletionNotice";

/** How long an alarm waits before it tries a recorded notice again. */
const RETRY_MS = 5 * 60_000;

/** How soon an object that keeps its storage runs its alarm: a periodic save's interval. */
const KEPT_ALARM_MS = 30_000;

/** How long the count may take. The runtime resets an object whose gate lasts 30 seconds. */
const COUNT_LIMIT_MS = 5_000;

/** Whether the site's row exists; throws when the database gives no count in time. */
export async function siteExists(db: D1Database, projectId: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the count of project ${projectId}'s row took too long`)), COUNT_LIMIT_MS);
  });
  try {
    const count = db
      .prepare("SELECT COUNT(*) AS found FROM projects WHERE id = ?")
      .bind(projectId)
      .first<{ found: unknown }>();
    const row = await Promise.race([count, late]);
    if (row?.found === 1) return true;
    if (row?.found === 0) return false;
  } finally {
    clearTimeout(timer);
  }
  throw new Error(`the count of project ${projectId}'s row was not answered`);
}

/**
 * `kept`: the site exists. `mismatch`: the notice names a site this object does
 * not belong to. `unknown`: whether the site exists was not established. After
 * these three nothing was deleted. `deleted`: the storage is empty. `failed`:
 * the site is gone and the storage refused the deletion.
 */
export type DeletionOutcome = "kept" | "mismatch" | "unknown" | "deleted" | "failed";

/**
 * What an alarm does about a recorded notice. `proceed`: nothing is owed, and
 * the alarm goes on as usual. `retry`: it goes on as usual, and `postpone` is
 * due after it. `stop`: the site is gone, so nothing else may run.
 * `unreadable`: storage refused the record, so the alarm has to run again.
 */
export type AlarmDeletion = "proceed" | "retry" | "stop" | "unreadable";

export interface DeletionDeps {
  db: () => D1Database;
  storage: () => DurableObjectStorage;
  /** The project the object is known to belong to, from memory or storage. */
  owner: () => Promise<number | null>;
  /** Runs once, when the site is found absent and before anything is deleted. */
  onAbsent: () => void;
  /** Discards this instance, so that the next event starts one from storage. */
  restart: () => void;
}

/** No method throws: each runs inside a gate, where a throw discards the object. */
export class StorageDeletion {
  /** The storage of a site found absent, kept for the deletion alone. */
  private emptying: DurableObjectStorage | null = null;
  /** The site a notice still to be completed names. */
  private owed: number | null = null;

  constructor(private readonly deps: DeletionDeps) {}

  /** Whether the storage is closed to everything but the deletion. */
  get closed(): boolean {
    return this.emptying !== null;
  }

  /**
   * Arm the alarm of a notice that waits for one, after a halt has deleted
   * whatever alarm was pending. An instance that has not met the notice finds
   * it in storage; with no notice, no alarm is armed.
   */
  async rearm(): Promise<void> {
    try {
      if (this.closed) return;
      this.owed ??= await this.recorded();
      // Through the accessor each time, so that a deletion begun meanwhile
      // refuses the write.
      if (this.owed === null || (await this.deps.storage().getAlarm()) !== null) return;
      await this.deps.storage().setAlarm(Date.now() + RETRY_MS);
    } catch (err) {
      console.error("[site-deletion] an alarm for a deletion notice could not be armed", err);
    }
  }

  /** Act on a signed notice that `projectId` was deleted. */
  async receive(projectId: number): Promise<DeletionOutcome> {
    const owned = await this.owns(projectId);
    if (owned === false) return "mismatch";
    this.owed = projectId;
    // With the owner unread, the alarm asks again before anything is deleted.
    if (!(await this.postpone()) || owned === null) return "unknown";
    const outcome = await this.attempt(projectId);
    // Again, because a deletion that failed may have removed the record.
    if (outcome === "failed") await this.postpone();
    return outcome;
  }

  /** Complete a recorded notice from an alarm, if there is one. */
  async resume(): Promise<AlarmDeletion> {
    try {
      // Closed storage answers no read, and what this instance knows stands.
      if (this.emptying === null) this.owed = await this.recorded();
    } catch (err) {
      console.error("[site-deletion] the record of a deletion notice could not be read", err);
      return "unreadable";
    }
    if (this.owed !== null) return await this.retry(this.owed);
    return this.closed ? "stop" : "proceed";
  }

  private async retry(projectId: number): Promise<AlarmDeletion> {
    const owned = await this.owns(projectId);
    if (owned === false) return (await this.clear(this.deps.storage())) ? "proceed" : "unreadable";
    const outcome = owned === null ? "unknown" : await this.attempt(projectId);
    if (outcome === "deleted") return "stop";
    if (outcome === "kept") return this.owed === null ? "proceed" : "unreadable";
    if (!this.closed) return "retry";
    return (await this.postpone()) ? "stop" : "unreadable";
  }

  /**
   * Record the notice still to be completed and arm an alarm for it, leaving an
   * alarm already pending where it stands. False when storage refused.
   */
  async postpone(): Promise<boolean> {
    try {
      const storage = this.emptying ?? this.deps.storage();
      await storage.put(NOTICE_KEY, this.owed);
      if ((await storage.getAlarm()) === null) await storage.setAlarm(Date.now() + RETRY_MS);
      return true;
    } catch (err) {
      console.error(`[site-deletion] the notice that project ${this.owed} was deleted could not be recorded`, err);
      return false;
    }
  }

  /**
   * Remove the record of an object that keeps its storage, and bring its alarm
   * forward: one armed for a retry would put off the next periodic save.
   */
  private async clear(storage: DurableObjectStorage): Promise<boolean> {
    try {
      await storage.delete([NOTICE_KEY]);
      this.owed = null;
      const soon = Date.now() + KEPT_ALARM_MS;
      const pending = await storage.getAlarm();
      if (pending !== null && pending > soon) await storage.setAlarm(soon);
      return true;
    } catch (err) {
      console.error("[site-deletion] the record of a deletion notice could not be cleared", err);
      return false;
    }
  }

  private async recorded(): Promise<number | null> {
    const stored = await this.deps.storage().get<unknown>(NOTICE_KEY);
    return typeof stored === "number" ? stored : null;
  }

  /** Whether the object may belong to `projectId`; null when storage did not say. */
  private async owns(projectId: number): Promise<boolean | null> {
    try {
      const owner = this.closed ? this.owed : await this.deps.owner();
      if (owner === null || owner === projectId) return true;
      console.error(`[site-deletion] a notice for project ${projectId} reached project ${owner}'s object`);
      return false;
    } catch (err) {
      console.error(`[site-deletion] whether the object is project ${projectId}'s could not be read`, err);
      return null;
    }
  }

  /** Count the row, whatever an earlier attempt found, and delete only if it is absent. */
  private async attempt(projectId: number): Promise<"kept" | "unknown" | "deleted" | "failed"> {
    try {
      if (await siteExists(this.deps.db(), projectId)) {
        const held = this.emptying;
        try {
          await this.clear(held ?? this.deps.storage());
          await held?.sync();
        } finally {
          // The document was unloaded, and a failed deletion may have removed
          // keys memory still counts on. A new instance starts from storage,
          // and its alarm finds a record that could not be removed.
          if (held !== null) this.deps.restart();
        }
        return "kept";
      }
      if (this.emptying === null) {
        this.emptying = this.deps.storage();
        this.deps.onAbsent();
      }
    } catch (err) {
      console.error(`[site-deletion] whether project ${projectId} still exists was not established`, err);
      return "unknown";
    }
    return await this.empty(this.emptying);
  }

  /**
   * On this compatibility date `deleteAll` leaves the alarm standing. It is
   * deleted second, so that a failed `deleteAll` leaves an alarm to try again.
   */
  private async empty(storage: DurableObjectStorage): Promise<"deleted" | "failed"> {
    try {
      await storage.deleteAll();
      await storage.deleteAlarm();
      this.owed = null;
      return "deleted";
    } catch (err) {
      console.error("[site-deletion] a deleted site's storage could not be emptied", err);
      return "failed";
    }
  }
}
