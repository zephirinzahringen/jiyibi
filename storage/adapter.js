/**
 * StorageAdapter —— 核心层与平台之间唯一的契约。
 * 任何适配器都必须实现下列方法；核心层只认这个接口，不认 IndexedDB / SQLite / fs。
 *
 * @typedef {{accounts:any[], categories:any[], transactions:any[], recurringRules:any[], meta:object}} State
 *
 * @interface StorageAdapter
 *  open(): Promise<void>                      建库 + prepareState() 跑迁移/播种
 *  dumpAll(): Promise<State>                  全量读出（快照、统计、CSV 共用）
 *  replaceAll(state: State): Promise<void>    整包覆盖（恢复用）
 *  saveRollback(state: State): Promise<string> 恢复前留底，返回底稿位置/文件名
 *  addTransaction(tx): Promise<void>          单事务提交，提交即落盘
 *  updateTransaction(id, patch): Promise<void>
 *  softDelete(id, at): Promise<void>
 *  purgeExpired(now, days=30): Promise<number>
 *  listTransactions(query): Promise<any[]>
 *  getMeta(): Promise<object>
 *  setMeta(patch): Promise<void>
 *
 * query 字段（Web 壳首版用 index + 内存过滤，见 indexeddb-adapter.js）：
 *  { keyword, from, to, accountIds[], categoryIds[], minMinor, maxMinor,
 *    types[], includeDeleted:boolean }
 */

export class StorageAdapter {
  constructor() {
    if (new.target === StorageAdapter) {
      // 允许被实例化做接口自测，但不提供任何实现
    }
  }
  _todo(name) { throw new Error(`StorageAdapter.${name}() 未实现`); }

  open() { return this._todo('open'); }
  dumpAll() { return this._todo('dumpAll'); }
  replaceAll() { return this._todo('replaceAll'); }
  saveRollback() { return this._todo('saveRollback'); }
  addTransaction() { return this._todo('addTransaction'); }
  updateTransaction() { return this._todo('updateTransaction'); }
  softDelete() { return this._todo('softDelete'); }
  purgeExpired() { return this._todo('purgeExpired'); }
  listTransactions() { return this._todo('listTransactions'); }
  getMeta() { return this._todo('getMeta'); }
  setMeta() { return this._todo('setMeta'); }
}
