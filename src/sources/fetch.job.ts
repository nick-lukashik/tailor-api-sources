import { createHash } from 'node:crypto'
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common'
import type { Counter } from '@prometheus-io/client'
import { sql } from 'drizzle-orm'
import { fromDrizzle, type JobWithMetadata, PgBoss } from 'pg-boss'
import { z } from 'zod'
import { DB } from '../common/database/database.js'
import { PG_BOSS } from '../common/jobs/jobs.module.js'
import { enqueueEvent } from '../common/messaging/outbox.js'
import { OutboxRelay } from '../common/messaging/outbox-relay.js'
import { Metrics } from '../common/metrics/metrics.js'
import type { Db, RawItemRow, Tx } from '../db/types.js'
import { FETCH_TIMEOUT_MS, FetchError } from '../fetch/fetch-http.js'
import type { ReadLink } from '../fetch/readers.js'
import { SourceAdapters } from './adapter.js'
import { TEXT_MAX } from './manual/old-format.js'
import { rawCreatedV1 } from './sources.events.js'
import { SourcesRepository } from './sources.repository.js'

export const FETCH_QUEUE = 'sources.fetch'

/** Two or three requests of 15 s each, plus the write. */
const EXPIRE_SECONDS = (3 * FETCH_TIMEOUT_MS) / 1000 + 30

/** Links a pod reads at once. */
export const FETCH_CONCURRENCY = 4

/** A page that gives less text than this is not a vacancy: a cookie wall, a login page, an empty shell. */
export const MIN_TEXT_LENGTH = 200

const payloadSchema = z.object({
    rawId: z.uuid(),
})

type Result = 'fetched' | 'needs_text' | 'retry' | 'skipped'

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

/**
 * `sources.fetch { rawId }`: reads the link of a queued raw item through its
 * source's adapter. A text becomes revision + 1 with the `sources.raw.created.v1`
 * event in the same transaction. A link that cannot be read, or gives too
 * little, leaves the item in `needs_text` with the reason, and what was
 * received is kept. Timeouts, network errors, 429 and 5xx are retried on the
 * queue first.
 */
@Injectable()
export class FetchJob implements OnModuleInit, OnApplicationBootstrap {
    private readonly logger = new Logger(FetchJob.name)
    private readonly results: Counter<'result' | 'reader'>

    constructor(
        @Inject(PG_BOSS) private readonly boss: PgBoss,
        @Inject(DB) private readonly db: Db,
        private readonly repository: SourcesRepository,
        private readonly adapters: SourceAdapters,
        private readonly relay: OutboxRelay,
        metrics: Metrics,
    ) {
        this.results = metrics.counter({
            name: 'sources_fetch_total',
            help: 'Link reads by result (fetched, needs_text, retry, skipped) and reader (greenhouse, lever, ashby, workable, page, none).',
            labelNames: [
                'result',
                'reader',
            ],
        })
    }

    async onModuleInit() {
        await this.boss.createQueue(FETCH_QUEUE, {
            retryLimit: 2,
            retryDelay: 10,
            retryBackoff: true,
            retryDelayMax: 120,
            expireInSeconds: EXPIRE_SECONDS,
        })
    }

    async onApplicationBootstrap() {
        await this.boss.work(
            FETCH_QUEUE,
            {
                pollingIntervalSeconds: 1,
                localConcurrency: FETCH_CONCURRENCY,
                includeMetadata: true,
            },
            async ([job]) => {
                if (!job) return
                const { result, reader } = await this.run(job)
                this.results.inc({
                    result,
                    reader,
                })
            },
        )
    }

    /** Queues the read of each item, committed or rolled back with `tx`. */
    async request(tx: Tx, rawIds: string[]) {
        for (const rawId of rawIds)
            await this.boss.send(
                FETCH_QUEUE,
                {
                    rawId,
                },
                {
                    db: fromDrizzle(tx, sql),
                },
            )
    }

    private async run(job: JobWithMetadata<unknown>): Promise<{
        result: Result
        reader: string
    }> {
        const none = (result: Result) => ({
            result,
            reader: 'none',
        })
        const payload = payloadSchema.safeParse(job.data)
        if (!payload.success) return none('skipped')
        const { rawId } = payload.data
        const item = await this.repository.findItem(rawId)
        if (!item?.url || item.state !== 'queued') return none('skipped')
        const source = await this.repository.findSource(item.sourceId)
        const adapter = source ? this.adapters.get(source.kind) : undefined
        if (!source || !adapter) {
            await this.needsText(item, 'no_adapter')
            return none('needs_text')
        }

        let read: ReadLink
        try {
            read = await adapter.read(item.url, job.signal)
        } catch (error) {
            const failure = error instanceof FetchError ? error : undefined
            if ((failure?.retryable ?? true) && job.retryCount < job.retryLimit) {
                this.logger.warn(
                    {
                        jobId: job.id,
                        rawId,
                        code: failure?.code ?? 'internal',
                        retryCount: job.retryCount,
                    },
                    'Link read failed, retrying',
                )
                this.results.inc(none('retry'))
                throw error
            }
            const code = failure?.code ?? 'internal'
            await this.needsText(item, code)
            this.logger.warn(
                {
                    jobId: job.id,
                    rawId,
                    code,
                },
                'Link could not be read',
            )
            return none('needs_text')
        }

        const text = read.text.slice(0, TEXT_MAX)
        if (text.length < MIN_TEXT_LENGTH) {
            await this.needsText(item, text ? 'too_short' : 'no_content', read)
            return {
                result: 'needs_text',
                reader: read.reader,
            }
        }
        const saved = await this.db.transaction(async tx => {
            const locked = await this.repository.lockItem(tx, rawId)
            // The person attached a text while the link was being read: theirs stays.
            if (locked?.state !== 'queued') return false
            const row = await this.repository.saveText(tx, rawId, {
                reader: read.reader,
                text,
                textSha256: sha256(text),
                documents: read.documents,
            })
            await enqueueEvent(tx, rawCreated(row, source.kind))
            return true
        })
        if (saved) this.relay.kick()
        this.logger.log(
            {
                jobId: job.id,
                rawId,
                reader: read.reader,
                chars: text.length,
                documents: read.documents.length,
                saved,
            },
            'Link read',
        )
        return {
            result: saved ? 'fetched' : 'skipped',
            reader: read.reader,
        }
    }

    private async needsText(item: RawItemRow, reason: string, read?: ReadLink) {
        await this.db.transaction(async tx => {
            const locked = await this.repository.lockItem(tx, item.id)
            if (locked?.state !== 'queued') return
            await this.repository.setState(tx, item.id, 'needs_text', reason, read?.documents)
        })
    }
}

/** The event of a raw item that has a text. */
export function rawCreated(row: RawItemRow, sourceKind: string) {
    return rawCreatedV1.create({
        aggregateId: row.id,
        payload: {
            rawId: row.id,
            revision: row.revision,
            sourceId: row.sourceId,
            sourceKind,
            addedBy: row.addedBy,
            textSha256: row.textSha256 ?? '',
        },
    })
}
