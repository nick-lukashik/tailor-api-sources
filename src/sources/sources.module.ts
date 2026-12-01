import { Module } from '@nestjs/common'
import { PageBrowser } from '../fetch/browser.js'
import { LinkReader } from '../fetch/link-reader.js'
import { SourceAdapters } from './adapter.js'
import { FetchJob } from './fetch.job.js'
import { ManualAdapter } from './manual/manual.adapter.js'
import { InternalSourcesController, SourcesController } from './sources.controller.js'
import { SourcesRepository } from './sources.repository.js'
import { SourcesService } from './sources.service.js'

/**
 * Sources, runs and raw items. A new kind of source is one more adapter in
 * the list of `SourceAdapters` below.
 */
@Module({
    controllers: [
        SourcesController,
        InternalSourcesController,
    ],
    providers: [
        PageBrowser,
        LinkReader,
        ManualAdapter,
        {
            provide: SourceAdapters,
            inject: [
                ManualAdapter,
            ],
            useFactory: (manual: ManualAdapter) =>
                new SourceAdapters([
                    manual,
                ]),
        },
        SourcesRepository,
        FetchJob,
        SourcesService,
    ],
})
export class SourcesModule {}
