import { Inject, Injectable } from '@nestjs/common'
import { DB } from '../common/database/database.js'
import { AppError, notFound } from '../common/http/app-error.js'
import { uuidv7 } from '../common/ids.js'
import { enqueueEvent } from '../common/messaging/outbox.js'
import { OutboxRelay } from '../common/messaging/outbox-relay.js'
import type { Db, NewRawItem, RawItemRow, RunRow } from '../db/types.js'
import { vacancyUrlKey } from '../fetch/url-key.js'
import { type Candidate, SourceAdapters } from './adapter.js'
import { FetchJob, rawCreated, sha256 } from './fetch.job.js'
import { MANUAL_KIND } from './manual/manual.adapter.js'
import { readOldFormat } from './manual/old-format.js'
import { SourcesRepository } from './sources.repository.js'
import {
    INTAKE_MAX_ITEMS,
    type RawItem,
    type RawItemFull,
    type RawItemText,
    type RawListQuery,
    type RawState,
    type RunWithItems,
} from './sources.schemas.js'

const MANUAL_SOURCE_NAME = 'Added by hand'

const urlKeyOf = (url: string | undefined) => {
    if (!url) return null
    try {
        return vacancyUrlKey(url)
    } catch {
        return null
    }
}

const toRun = (row: RunRow) => ({
    id: row.id,
    sourceId: row.sourceId,
    startedBy: row.startedBy,
    items: row.items,
    skipped: row.skipped,
    createdAt: row.createdAt.toISOString(),
})

export const toRawItem = (row: RawItemRow): RawItem => ({
    id: row.id,
    runId: row.runId,
    sourceId: row.sourceId,
    addedBy: row.addedBy,
    position: row.position,
    input: row.input as RawItem['input'],
    url: row.url,
    urlKey: row.urlKey,
    state: row.state as RawState,
    reason: row.reason,
    reader: row.reader as RawItem['reader'],
    revision: row.revision,
    textLength: row.text.length,
    textSha256: row.textSha256,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
})

/**
 * Runs and raw items. A run turns what its source's adapter found into raw
 * items in one transaction: an item with a text is ready at once (revision 1,
 * the event in the outbox), an item with only a link is queued for its reader.
 */
@Injectable()
export class SourcesService {
    constructor(
        @Inject(DB) private readonly db: Db,
        private readonly repository: SourcesRepository,
        private readonly adapters: SourceAdapters,
        private readonly fetchJob: FetchJob,
        private readonly relay: OutboxRelay,
    ) {}

    /** A person adds vacancies by hand: links, texts, or both. */
    async intake(userId: string, input: Candidate[], skipped?: number): Promise<RunWithItems> {
        const adapter = this.adapters.get(MANUAL_KIND)
        if (!adapter) throw new Error('no manual adapter')
        const candidates = await adapter.discover(input)
        const result = await this.db.transaction(async tx => {
            const source = await this.repository.ensureSource(tx, MANUAL_KIND, userId, MANUAL_SOURCE_NAME)
            const run = await this.repository.insertRun(tx, source.id, userId, candidates.length, skipped ?? 0)
            const rows = await this.repository.insertItems(
                tx,
                candidates.map((candidate, position): NewRawItem => {
                    const text = candidate.text ?? ''
                    return {
                        id: uuidv7(),
                        runId: run.id,
                        sourceId: source.id,
                        addedBy: userId,
                        position,
                        input: text ? 'text' : 'link',
                        url: candidate.url ?? null,
                        urlKey: urlKeyOf(candidate.url),
                        state: text ? 'fetched' : 'queued',
                        reader: text ? 'text' : null,
                        text,
                        textSha256: text ? sha256(text) : null,
                        revision: text ? 1 : 0,
                    }
                }),
            )
            for (const row of rows) if (row.state === 'fetched') await enqueueEvent(tx, rawCreated(row, source.kind))
            await this.fetchJob.request(
                tx,
                rows.filter(row => row.state === 'queued').map(row => row.id),
            )
            return {
                run,
                rows,
            }
        })
        this.relay.kick()
        return {
            run: toRun(result.run),
            items: result.rows.sort((a, b) => a.position - b.position).map(toRawItem),
            ...(skipped === undefined
                ? {}
                : {
                      skipped,
                  }),
        }
    }

    /** The vacancies of a JSON file of the old format. */
    async importFile(userId: string, file: unknown): Promise<RunWithItems> {
        const read = readOldFormat(file)
        const problem = (message: string) =>
            new AppError('VALIDATION_FAILED', 'Request validation failed', [
                {
                    path: 'file',
                    message,
                },
            ])
        if (!read) throw problem('Not a vacancy file: a list, { items }, { vacancies } or one vacancy with url or text')
        if (read.candidates.length === 0) throw problem('No vacancy in the file has a link or a text')
        if (read.candidates.length > INTAKE_MAX_ITEMS)
            throw problem(`At most ${INTAKE_MAX_ITEMS} vacancies in one file`)
        return this.intake(userId, read.candidates, read.skipped)
    }

    async runs(userId: string) {
        return {
            items: (await this.repository.listRuns(userId, 50)).map(toRun),
        }
    }

    async run(userId: string, runId: string): Promise<RunWithItems> {
        const run = await this.repository.findRun(runId)
        if (!run || run.startedBy !== userId) throw notFound('Run')
        return {
            run: toRun(run),
            items: (await this.repository.itemsOfRun(runId)).map(toRawItem),
        }
    }

    async items(userId: string, query: RawListQuery) {
        const rows = query.ids
            ? await this.repository.findItems(query.ids, userId)
            : await this.repository.inState(query.state ?? 'needs_text', userId, INTAKE_MAX_ITEMS)
        return {
            items: rows.map(toRawItem),
        }
    }

    async item(userId: string, rawId: string): Promise<RawItemText> {
        const row = await this.owned(userId, rawId)
        return {
            ...toRawItem(row),
            text: row.text,
            documents: row.documents.map(document => ({
                kind: document.kind,
                url: document.url,
                format: document.format,
                length: document.body.length,
                truncated: document.truncated,
            })),
        }
    }

    /** For the parser: any item, whole. */
    async full(rawId: string): Promise<RawItemFull> {
        const row = await this.repository.findItem(rawId)
        if (!row) throw notFound('Raw item')
        const source = await this.repository.findSource(row.sourceId)
        return {
            ...toRawItem(row),
            sourceKind: source?.kind ?? '',
            text: row.text,
            documents: row.documents,
        }
    }

    /** The person gives the text themselves: a new revision, announced. Not while the link is being read. */
    async attachText(userId: string, rawId: string, text: string): Promise<RawItem> {
        await this.owned(userId, rawId)
        const row = await this.db.transaction(async tx => {
            const locked = await this.repository.lockItem(tx, rawId)
            if (!locked) throw notFound('Raw item')
            if (locked.state === 'queued')
                throw new AppError('CONFLICT', 'The link is being read; attach the text once it has finished')
            const textSha256 = sha256(text)
            if (locked.textSha256 === textSha256) return locked
            const saved = await this.repository.saveText(tx, rawId, {
                reader: 'text',
                text,
                textSha256,
            })
            const source = await this.repository.findSource(saved.sourceId)
            await enqueueEvent(tx, rawCreated(saved, source?.kind ?? MANUAL_KIND))
            return saved
        })
        this.relay.kick()
        return toRawItem(row)
    }

    /** Reads the link again: only for an item that needs a text and has a link. */
    async retry(userId: string, rawId: string): Promise<RawItem> {
        await this.owned(userId, rawId)
        const row = await this.db.transaction(async tx => {
            const locked = await this.repository.lockItem(tx, rawId)
            if (!locked) throw notFound('Raw item')
            if (locked.state !== 'needs_text' || !locked.url)
                throw new AppError('CONFLICT', 'Only an item with a link that needs a text can be read again')
            const queued = await this.repository.setState(tx, rawId, 'queued', null)
            await this.fetchJob.request(tx, [
                rawId,
            ])
            return queued
        })
        return toRawItem(row)
    }

    async sources(userId: string) {
        return {
            items: (await this.repository.listSources(userId)).map(row => ({
                id: row.id,
                kind: row.kind,
                name: row.name,
                createdAt: row.createdAt.toISOString(),
            })),
            kinds: this.adapters.kinds(),
        }
    }

    private async owned(userId: string, rawId: string): Promise<RawItemRow> {
        const row = await this.repository.findItem(rawId)
        if (!row || row.addedBy !== userId) throw notFound('Raw item')
        return row
    }
}
