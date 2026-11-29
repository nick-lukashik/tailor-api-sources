import type { ReadLink } from '../fetch/readers.js'

/** One vacancy a source found: a link to read, a text, or both (the text wins, the link is kept). */
export type Candidate = {
    url?: string
    text?: string
}

/**
 * A kind of source. `manual` is the only one so far; a Telegram channel or a
 * board feed is one more adapter, and nothing else changes: the service turns
 * candidates into raw items, reads their links in jobs and announces the texts.
 */
export type SourceAdapter<Input = unknown> = {
    /** Stored in `sources.kind`. */
    readonly kind: string
    /** What one run of the source found. For `manual`: what the person gave. */
    discover(input: Input): Promise<Candidate[]> | Candidate[]
    /** The text behind a candidate's link. Throws `FetchError` with a short code. */
    read(url: string, signal?: AbortSignal): Promise<ReadLink>
}

/** The adapters by kind. */
export class SourceAdapters {
    private readonly byKind = new Map<string, SourceAdapter>()

    constructor(adapters: SourceAdapter[]) {
        for (const adapter of adapters) {
            if (this.byKind.has(adapter.kind)) throw new Error(`Two source adapters of kind ${adapter.kind}`)
            this.byKind.set(adapter.kind, adapter)
        }
    }

    get(kind: string): SourceAdapter | undefined {
        return this.byKind.get(kind)
    }

    kinds(): string[] {
        return [
            ...this.byKind.keys(),
        ]
    }
}
