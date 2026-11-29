import { Injectable } from '@nestjs/common'
import { LinkReader } from '../../fetch/link-reader.js'
import type { ReadLink } from '../../fetch/readers.js'
import type { Candidate, SourceAdapter } from '../adapter.js'

export const MANUAL_KIND = 'manual'

/** What a person adds by hand: links and pasted texts, one by one, in a batch or from a file. */
@Injectable()
export class ManualAdapter implements SourceAdapter<Candidate[]> {
    readonly kind = MANUAL_KIND

    constructor(private readonly links: LinkReader) {}

    /** Nothing to look for: the candidates are what the person gave. */
    discover(input: Candidate[]): Candidate[] {
        return input
    }

    read(url: string, signal?: AbortSignal): Promise<ReadLink> {
        return this.links.read(url, signal)
    }
}
