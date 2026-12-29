import type { OutreachSnapshot, SaveObservationInput } from '../domain/types';
import { appendObservations } from '../domain/observations';
import { validateSnapshot } from '../domain/schema';
import { alignDemoSnapshot } from './demoGeometry';

export class PersistenceError extends Error {
  constructor(message: string, public readonly cause?: unknown) { super(message); this.name = 'PersistenceError'; }
}
export interface PersistenceAdapter { read(key: string): string | null; write(key: string, value: string): void; remove?(key: string): void; }
// A fresh instance per preview. Ending the preview drops all references, including options.
export class MemoryPersistenceAdapter implements PersistenceAdapter {
  private readonly data = new Map<string, string>();
  read(key: string) { return this.data.get(key) ?? null; }
  write(key: string, value: string) { this.data.set(key, value); }
  remove(key: string) { this.data.delete(key); }
}

export class LocalStoragePersistenceAdapter implements PersistenceAdapter {
  constructor(private readonly storage?: Storage) {}
  read(key: string): string | null {
    try { return (this.storage ?? globalThis.localStorage).getItem(key); }
    catch (error) { throw new PersistenceError('未能讀取本機資料，原有記錄仍保留。', error); }
  }
  write(key: string, value: string): void {
    try { (this.storage ?? globalThis.localStorage).setItem(key, value); }
    catch (error) { throw new PersistenceError('本機儲存失敗。草稿仍保留，請確認瀏覽器儲存空間後重試。', error); }
  }
  remove(key: string): void {
    try { (this.storage ?? globalThis.localStorage).removeItem(key); }
    catch (error) { throw new PersistenceError('未能清空本機資料，原有記錄仍保留。', error); }
  }
}

/** Save once, then publish to application state. Failures never look successful. */
export class OutreachRepository {
  constructor(private readonly adapter: PersistenceAdapter, private readonly key = 'careflow-field-outreach.snapshot') {}
  getSnapshot(): OutreachSnapshot | undefined {
    const raw = this.adapter.read(this.key);
    if (!raw) return undefined;
    try { return alignDemoSnapshot(validateSnapshot(JSON.parse(raw))); }
    catch (error) { throw new PersistenceError('本機資料格式不完整，尚未取代或刪除。', error); }
  }
  replaceSnapshot(snapshot: OutreachSnapshot): OutreachSnapshot { return this.persist(snapshot); }
  /** The form this repository would store, without writing it. */
  prepare(value: OutreachSnapshot): OutreachSnapshot { return alignDemoSnapshot(validateSnapshot(value)); }
  /** Delete this workspace from this browser. Only an explicit person action calls this. */
  clear(): void {
    if (!this.adapter.remove) throw new PersistenceError('此儲存方式不支援清空。');
    this.adapter.remove(this.key);
  }
  saveObservation(input: SaveObservationInput): OutreachSnapshot { return this.saveObservations([input]); }
  /**
   * Append a batch of observations as one change. The batch is prepared in full before
   * anything is written (see domain/observations.ts), so a batch the snapshot would refuse
   * leaves the stored data exactly as it was rather than half-applied.
   */
  saveObservations(inputs: readonly SaveObservationInput[]): OutreachSnapshot {
    const snapshot = this.getSnapshot();
    if (!snapshot) throw new PersistenceError('請先匯入合成資料再記錄到訪。');
    const result = appendObservations(snapshot, inputs);
    if ('error' in result) throw new PersistenceError(result.error, result.cause);
    // Nothing added: an entry already stored, sent again. Do not rewrite the same data.
    return result.snapshot === snapshot ? snapshot : this.persist(result.snapshot);
  }
  private persist(value: OutreachSnapshot): OutreachSnapshot {
    let snapshot: OutreachSnapshot;
    try { snapshot = this.prepare(value); }
    catch (error) { throw new PersistenceError('資料關聯或格式不正確，原有資料未改動。', error); }
    try { this.adapter.write(this.key, JSON.stringify(snapshot)); }
    catch (error) { if (error instanceof PersistenceError) throw error; throw new PersistenceError('本機儲存失敗，原有資料未改動。', error); }
    return snapshot;
  }
}
