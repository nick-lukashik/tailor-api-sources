import { Inject, Injectable } from '@nestjs/common'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { DB } from '../common/database/database.js'
import { uuidv7 } from '../common/ids.js'
import { rawItems, runs, sources } from '../db/schema.js'
import type { Db, NewRawItem, RawItemRow, RunRow, SourceRow, Tx } from '../db/types.js'
import type { RawDocument } from '../fetch/readers.js'

/** SQL of sources, runs and raw items. */
@Injectable()
export class SourcesRepository {
    constructor(@Inject(DB) private readonly db: Db) {}

    /** The person's source of this kind and name, created on first use. */
    async ensureSource(tx: Tx, kind: string, ownerId: string, name: string): Promise<SourceRow> {
        await tx
            .insert(sources)
            .values({
                id: uuidv7(),
                kind,
                ownerId,
                name,
            })
            .onConflictDoNothing()
        const [row] = await tx
            .select()
            .from(sources)
            .where(and(eq(sources.kind, kind), eq(sources.ownerId, ownerId), eq(sources.name, name)))
        if (!row) throw new Error('source was not created')
        return row
    }

    listSources(ownerId: string): Promise<SourceRow[]> {
        return this.db.select().from(sources).where(eq(sources.ownerId, ownerId)).orderBy(asc(sources.id))
    }

    async findSource(id: string): Promise<SourceRow | undefined> {
        const [row] = await this.db.select().from(sources).where(eq(sources.id, id))
        return row
    }

    async insertRun(tx: Tx, sourceId: string, startedBy: string | null, items: number): Promise<RunRow> {
        const [row] = await tx
            .insert(runs)
            .values({
                id: uuidv7(),
                sourceId,
                startedBy,
                items,
            })
            .returning()
        if (!row) throw new Error('run was not created')
        return row
    }

    async insertItems(tx: Tx, items: NewRawItem[]): Promise<RawItemRow[]> {
        if (items.length === 0) return []
        return tx.insert(rawItems).values(items).returning()
    }

    listRuns(startedBy: string, limit: number): Promise<RunRow[]> {
        return this.db.select().from(runs).where(eq(runs.startedBy, startedBy)).orderBy(desc(runs.id)).limit(limit)
    }

    async findRun(id: string): Promise<RunRow | undefined> {
        const [row] = await this.db.select().from(runs).where(eq(runs.id, id))
        return row
    }

    itemsOfRun(runId: string): Promise<RawItemRow[]> {
        return this.db.select().from(rawItems).where(eq(rawItems.runId, runId)).orderBy(asc(rawItems.position))
    }

    async findItem(id: string, executor: Db | Tx = this.db): Promise<RawItemRow | undefined> {
        const [row] = await executor.select().from(rawItems).where(eq(rawItems.id, id))
        return row
    }

    findItems(ids: string[], addedBy: string): Promise<RawItemRow[]> {
        return this.db
            .select()
            .from(rawItems)
            .where(and(inArray(rawItems.id, ids), eq(rawItems.addedBy, addedBy)))
            .orderBy(asc(rawItems.id))
    }

    /** The person's items in one state, the most recently changed first. */
    inState(state: string, addedBy: string, limit: number): Promise<RawItemRow[]> {
        return this.db
            .select()
            .from(rawItems)
            .where(and(eq(rawItems.addedBy, addedBy), eq(rawItems.state, state)))
            .orderBy(desc(rawItems.updatedAt), desc(rawItems.id))
            .limit(limit)
    }

    /**
     * Links waiting for a text (with one of `reasons` when given), the oldest
     * first, locked; items locked by another change are skipped. An item whose
     * text the person gave is never among them.
     */
    waitingForText(tx: Tx, reasons: string[] | undefined, limit: number): Promise<RawItemRow[]> {
        return tx
            .select()
            .from(rawItems)
            .where(
                and(
                    eq(rawItems.state, 'needs_text'),
                    isNotNull(rawItems.url),
                    or(isNull(rawItems.reader), ne(rawItems.reader, 'text')),
                    reasons ? inArray(rawItems.reason, reasons) : undefined,
                ),
            )
            .orderBy(asc(rawItems.updatedAt), asc(rawItems.id))
            .limit(limit)
            .for('update', {
                skipLocked: true,
            })
    }

    /** Items back to `queued` for their reader. */
    async requeue(tx: Tx, ids: string[]): Promise<void> {
        if (ids.length === 0) return
        await tx
            .update(rawItems)
            .set({
                state: 'queued',
                reason: null,
                updatedAt: new Date(),
            })
            .where(and(inArray(rawItems.id, ids), eq(rawItems.state, 'needs_text')))
    }

    /** The item locked for a change of its state. */
    async lockItem(tx: Tx, id: string): Promise<RawItemRow | undefined> {
        const [row] = await tx.select().from(rawItems).where(eq(rawItems.id, id)).for('update')
        return row
    }

    /** A new text: the next revision. */
    async saveText(
        tx: Tx,
        id: string,
        value: {
            reader: string
            text: string
            textSha256: string
            documents?: RawDocument[]
        },
    ): Promise<RawItemRow> {
        const [row] = await tx
            .update(rawItems)
            .set({
                state: 'fetched',
                reason: null,
                reader: value.reader,
                text: value.text,
                textSha256: value.textSha256,
                ...(value.documents
                    ? {
                          documents: value.documents,
                      }
                    : {}),
                revision: sql`${rawItems.revision} + 1`,
                updatedAt: new Date(),
            })
            .where(eq(rawItems.id, id))
            .returning()
        if (!row) throw new Error('raw item is gone')
        return row
    }

    async setState(
        tx: Tx,
        id: string,
        state: 'queued' | 'needs_text',
        reason: string | null,
        documents?: RawDocument[],
    ): Promise<RawItemRow> {
        const [row] = await tx
            .update(rawItems)
            .set({
                state,
                reason,
                ...(documents
                    ? {
                          documents,
                      }
                    : {}),
                updatedAt: new Date(),
            })
            .where(eq(rawItems.id, id))
            .returning()
        if (!row) throw new Error('raw item is gone')
        return row
    }
}
