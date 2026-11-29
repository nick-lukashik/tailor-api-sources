import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { RawDocument } from '../fetch/readers.js'

// Platform tables every service with events carries: outbox and inbox.
export { inbox, outbox } from '../common/messaging/outbox.schema.js'

/** Millisecond precision, so an ISO string from JSON round-trips exactly. */
const at = (name: string) =>
    timestamp(name, {
        withTimezone: true,
        precision: 3,
    })

/** Where vacancies come from. `manual` is one per person: what they paste themselves. */
export const sources = pgTable(
    'sources',
    {
        /** UUID v7, made by the service. */
        id: uuid('id').primaryKey(),
        /** The adapter that reads this source (`src/sources/adapter.ts`). */
        kind: text('kind').notNull(),
        /** The person the source belongs to; null for a source shared by everyone. */
        ownerId: uuid('owner_id'),
        name: text('name').notNull(),
        /** The adapter's own settings (a channel, a board, a feed address). */
        config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
        createdAt: at('created_at').notNull().defaultNow(),
    },
    t => [
        uniqueIndex('sources_kind_owner_name_idx').on(t.kind, t.ownerId, t.name),
    ],
)

/** One pass over a source: an intake of a person, later a scheduled read of a channel or a feed. */
export const runs = pgTable(
    'runs',
    {
        id: uuid('id').primaryKey(),
        sourceId: uuid('source_id')
            .notNull()
            .references(() => sources.id),
        /** The person who started it; null for a scheduled run. */
        startedBy: uuid('started_by'),
        /** How many raw items the run made. */
        items: integer('items').notNull(),
        /** Entries of an imported file that had neither a link nor a text: not raw items, only counted. */
        skipped: integer('skipped').notNull().default(0),
        createdAt: at('created_at').notNull().defaultNow(),
    },
    t => [
        index('runs_started_by_idx').on(t.startedBy, t.id.desc()),
    ],
)

/**
 * A vacancy as the source gave it: the link, the text read from it or pasted,
 * and what the reader received. The text changes only by the reader or by the
 * person attaching one; each change is a new `revision`.
 */
export const rawItems = pgTable(
    'raw_items',
    {
        id: uuid('id').primaryKey(),
        runId: uuid('run_id')
            .notNull()
            .references(() => runs.id),
        sourceId: uuid('source_id')
            .notNull()
            .references(() => sources.id),
        /** The person who added it; null when a source found it on its own. */
        addedBy: uuid('added_by'),
        /** Order within the run. */
        position: integer('position').notNull(),
        /** What was given: a link to read, or the text itself. */
        input: text('input').notNull(),
        url: text('url'),
        /** The link without tracking params, to find the same vacancy again. */
        urlKey: text('url_key'),
        state: text('state').notNull(),
        /** Why the item needs a text: the reader's short code (`http_403`, `no_content`, `timeout`). */
        reason: text('reason'),
        /** Who made the text: a reader of a link, or `text` for a pasted one. */
        reader: text('reader'),
        text: text('text').notNull().default(''),
        textSha256: text('text_sha256'),
        documents: jsonb('documents').$type<RawDocument[]>().notNull().default([]),
        /** 0 until there is a text; + 1 with every new text. */
        revision: integer('revision').notNull().default(0),
        createdAt: at('created_at').notNull().defaultNow(),
        updatedAt: at('updated_at').notNull().defaultNow(),
    },
    t => [
        index('raw_items_run_idx').on(t.runId, t.position),
        index('raw_items_url_key_idx').on(t.urlKey),
        index('raw_items_added_by_state_idx').on(t.addedBy, t.state),
        check('raw_items_input', sql`${t.input} in ('link', 'text')`),
        check('raw_items_state', sql`${t.state} in ('queued', 'fetched', 'needs_text')`),
    ],
)
