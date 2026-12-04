/**
 * StorageAdapter —— 核心层与平台之间唯一的契约。
 * 任何适配器都必须实现下列方法；核心层只认这个接口，不认 IndexedDB / SQLite / fs。
 *
 * @typedef {{accounts:any[], categories:any[], transactions:any[], recurringRules:any[], meta:object}} State
 *
 * @interface StorageAdapter
 *  open(): Promise<void>                      建库 + prepareState() 跑迁移/播种
 *  dumpAll(): Promise<State>                  全量读出（快照、统计、CSV 共用）
 *  replaceAll(state: State): Promise<void>    整包覆盖（恢复用；不动 rollbacks）
 *  saveRollback(state, reason): Promise<string> 恢复前留底，存本地 rollbacks，返回 id
 *  listRollbacks(): Promise<any[]>            底稿摘要
 *  restoreRollback(id): Promise<void>         用底稿回滚当前库
 *
 *  addTransaction(tx) / updateTransaction(id, patch) / softDelete(id, at)
 *  restoreTransaction(id) / hardDeleteTransaction(id) / purgeExpired(now, days=30)
 *  listTransactions(query)
 *
 *  saveAccount(a) / deleteAccount(id)        有关联流水时自动转归档
 *  saveCategory(c) / deleteCategory(id)
 *  saveRecurringRule(r) / deleteRecurringRule(id)
 *  applyRecurringGeneration(newTxs, rules)   补跑结果单事务落盘
 *
 *  getMeta() / setMeta(patch)
 *
 * query 字段（Web 壳首版用 index + 内存过滤）：
 *  { keyword, from, to, accountIds[], categoryIds[], minMinor, maxMinor,
 *    types[], includeDeleted:boolean }
 */

export class StorageAdapter {
  _todo(name) { throw new Error(`StorageAdapter.${name}() 未实现`); }

  open() { return this._todo('open'); }
  dumpAll() { return this._todo('dumpAll'); }
  replaceAll() { return this._todo('replaceAll'); }
  saveRollback() { return this._todo('saveRollback'); }
  listRollbacks() { return this._todo('listRollbacks'); }
  restoreRollback() { return this._todo('restoreRollback'); }
  addTransaction() { return this._todo('addTransaction'); }
  updateTransaction() { return this._todo('updateTransaction'); }
  softDelete() { return this._todo('softDelete'); }
  restoreTransaction() { return this._todo('restoreTransaction'); }
  hardDeleteTransaction() { return this._todo('hardDeleteTransaction'); }
  purgeExpired() { return this._todo('purgeExpired'); }
  listTransactions() { return this._todo('listTransactions'); }
  saveAccount() { return this._todo('saveAccount'); }
  deleteAccount() { return this._todo('deleteAccount'); }
  saveCategory() { return this._todo('saveCategory'); }
  deleteCategory() { return this._todo('deleteCategory'); }
  saveRecurringRule() { return this._todo('saveRecurringRule'); }
  deleteRecurringRule() { return this._todo('deleteRecurringRule'); }
  applyRecurringGeneration() { return this._todo('applyRecurringGeneration'); }
  getMeta() { return this._todo('getMeta'); }
  setMeta() { return this._todo('setMeta'); }
}
