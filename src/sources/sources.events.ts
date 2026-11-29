import { z } from 'zod'
import { defineEvent } from '../common/messaging/event.js'

/** The producer name of this service's events: exchange `tailor-sources.events`. */
export const SOURCES_PRODUCER = 'tailor-sources'

/**
 * Public contract: a raw item has a text to parse, for the first time or a new
 * one (`revision`). Only ids and versions: the text is asked from this service
 * (`GET /api/v1/internal/raw/:id`).
 */
export const rawCreatedV1 = defineEvent(
    'sources.raw.created.v1',
    SOURCES_PRODUCER,
    z.object({
        rawId: z.uuid(),
        revision: z.number().int().min(1),
        sourceId: z.uuid(),
        sourceKind: z.string(),
        /** The person who added it; null when a source found it on its own. */
        addedBy: z.uuid().nullable(),
        textSha256: z.string(),
    }),
)
