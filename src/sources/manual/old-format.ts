import { z } from 'zod'
import type { Candidate } from '../adapter.js'

/** A text longer than this is cut: no posting is. */
export const TEXT_MAX = 100_000

const link = z
    .url({
        protocol: /^https?$/,
    })
    .max(2048)

/**
 * A vacancy of an exported file. The old Tailor wrote `url` and `text`; its
 * exports of applications wrote `rawText`; other fields (title, company,
 * status) are ignored, the parser reads them from the text again.
 */
const oldItem = z
    .looseObject({
        url: z.string().nullish(),
        link: z.string().nullish(),
        text: z.string().nullish(),
        rawText: z.string().nullish(),
    })
    .transform(item => {
        const url = link.safeParse((item.url ?? item.link ?? '').trim())
        const text = (item.text ?? item.rawText ?? '').trim().slice(0, TEXT_MAX)
        return {
            ...(url.success
                ? {
                      url: url.data,
                  }
                : {}),
            ...(text
                ? {
                      text,
                  }
                : {}),
        } satisfies Candidate
    })

const oldFile = z.union([
    z.array(oldItem),
    z
        .looseObject({
            items: z.array(oldItem),
        })
        .transform(file => file.items),
    z
        .looseObject({
            vacancies: z.array(oldItem),
        })
        .transform(file => file.vacancies),
    oldItem.transform(item => [
        item,
    ]),
])

/**
 * The vacancies of a JSON file of the old format: a list, `{ items }`,
 * `{ vacancies }` or one vacancy. Entries with neither a link nor a text are
 * left out and counted. Undefined when the file is none of these.
 */
export function readOldFormat(file: unknown):
    | {
          candidates: Candidate[]
          skipped: number
      }
    | undefined {
    const parsed = oldFile.safeParse(file)
    if (!parsed.success) return undefined
    const candidates = parsed.data.filter(item => item.url !== undefined || item.text !== undefined)
    return {
        candidates,
        skipped: parsed.data.length - candidates.length,
    }
}
