import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { TxOf } from '../common/database/database.js'
import type * as schema from './schema.js'

/** This service's Drizzle handle: `@Inject(DB) db: Db`. */
export type Db = NodePgDatabase<typeof schema>
export type Tx = TxOf<Db>

export type SourceRow = typeof schema.sources.$inferSelect
export type RunRow = typeof schema.runs.$inferSelect
export type RawItemRow = typeof schema.rawItems.$inferSelect
export type NewRawItem = typeof schema.rawItems.$inferInsert
