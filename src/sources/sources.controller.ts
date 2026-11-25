import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common'
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { AccessClaims } from '@nick-lukashik/auth'
import { Caller, Internal } from '@nick-lukashik/auth/nest'
import { TailorAccess } from '../access/access.guard.js'
import { notFound } from '../common/http/app-error.js'
import { ApiErrors } from '../common/openapi/openapi.js'
import {
    type AttachText,
    attachTextSchema,
    type Intake,
    type IntakeImport,
    importSchema,
    intakeSchema,
    type RawListQuery,
    rawItemFullSchema,
    rawItemSchema,
    rawItemTextSchema,
    rawListQuerySchema,
    rawListSchema,
    runListSchema,
    runWithItemsSchema,
    sourceListSchema,
} from './sources.schemas.js'
import { SourcesService } from './sources.service.js'

const uuid = () =>
    new ParseUUIDPipe({
        exceptionFactory: () => notFound('Raw item'),
    })

/** What a person adds by hand and how each item is doing. */
@ApiTags('sources')
@Controller()
@TailorAccess()
export class SourcesController {
    constructor(private readonly service: SourcesService) {}

    @Post('intake')
    @ApiOperation({
        summary: 'Add vacancies by hand: a link, a pasted text or both, one or up to 200',
        description:
            'One run with a raw item per entry. An entry with a text is ready at once; an entry with only a link is read in the background (`queued`, then `fetched` or `needs_text`).',
    })
    @ApiCreatedResponse({
        standardSchema: runWithItemsSchema,
    })
    @ApiErrors(400, 401, 403, 413)
    intake(
        @Caller() caller: AccessClaims,
        @Body({
            schema: intakeSchema,
        })
        body: Intake,
    ) {
        return this.service.intake(
            caller.userId,
            body.items.map(item => ({
                ...(item.url === undefined
                    ? {}
                    : {
                          url: item.url,
                      }),
                ...(item.text
                    ? {
                          text: item.text,
                      }
                    : {}),
            })),
        )
    }

    @Post('intake/import')
    @ApiOperation({
        summary: 'Add the vacancies of a JSON file of the old format',
        description:
            'The file is a list of vacancies, `{ items }`, `{ vacancies }` or one vacancy; each has `url` (or `link`) and `text` (or `rawText`). Other fields are ignored. Entries with neither are skipped and counted.',
    })
    @ApiCreatedResponse({
        standardSchema: runWithItemsSchema,
    })
    @ApiErrors(400, 401, 403, 413)
    import(
        @Caller() caller: AccessClaims,
        @Body({
            schema: importSchema,
        })
        body: IntakeImport,
    ) {
        return this.service.importFile(caller.userId, body.file)
    }

    @Get('runs')
    @ApiOperation({
        summary: "The caller's runs, newest first (at most 50)",
    })
    @ApiOkResponse({
        standardSchema: runListSchema,
    })
    @ApiErrors(401, 403)
    runs(@Caller() caller: AccessClaims) {
        return this.service.runs(caller.userId)
    }

    @Get('runs/:id')
    @ApiOperation({
        summary: 'A run with its raw items, without the texts',
    })
    @ApiOkResponse({
        standardSchema: runWithItemsSchema,
    })
    @ApiErrors(401, 403, 404)
    run(
        @Caller() caller: AccessClaims,
        @Param(
            'id',
            new ParseUUIDPipe({
                exceptionFactory: () => notFound('Run'),
            }),
        )
        id: string,
    ) {
        return this.service.run(caller.userId, id)
    }

    @Get('raw')
    @ApiOperation({
        summary:
            "Raw items by id (`ids=a,b`) or by state (`state=needs_text`, the newest 200), the caller's only, without the texts",
    })
    @ApiOkResponse({
        standardSchema: rawListSchema,
    })
    @ApiErrors(400, 401, 403)
    items(
        @Caller() caller: AccessClaims,
        @Query({
            schema: rawListQuerySchema,
        })
        query: RawListQuery,
    ) {
        return this.service.items(caller.userId, query)
    }

    @Get('raw/:id')
    @ApiOperation({
        summary: 'A raw item with its text and the list of what the reader received',
    })
    @ApiOkResponse({
        standardSchema: rawItemTextSchema,
    })
    @ApiErrors(401, 403, 404)
    item(@Caller() caller: AccessClaims, @Param('id', uuid()) id: string) {
        return this.service.item(caller.userId, id)
    }

    @Post('raw/:id/text')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: 'Attach the text of the vacancy: for an item that needs one, or to replace what was read',
        description: 'A new revision of the item, parsed again. 409 while the link is still being read.',
    })
    @ApiOkResponse({
        standardSchema: rawItemSchema,
    })
    @ApiErrors(400, 401, 403, 404, 409, 413)
    attachText(
        @Caller() caller: AccessClaims,
        @Param('id', uuid()) id: string,
        @Body({
            schema: attachTextSchema,
        })
        body: AttachText,
    ) {
        return this.service.attachText(caller.userId, id, body.text)
    }

    @Post('raw/:id/retry')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: 'Read the link of an item that needs a text once more',
    })
    @ApiOkResponse({
        standardSchema: rawItemSchema,
    })
    @ApiErrors(401, 403, 404, 409)
    retry(@Caller() caller: AccessClaims, @Param('id', uuid()) id: string) {
        return this.service.retry(caller.userId, id)
    }

    @Get('sources')
    @ApiOperation({
        summary: "The caller's sources and the kinds of source the service can read",
    })
    @ApiOkResponse({
        standardSchema: sourceListSchema,
    })
    @ApiErrors(401, 403)
    sources(@Caller() caller: AccessClaims) {
        return this.service.sources(caller.userId)
    }
}

/** For the parser, with this service's token: a raw item whole. */
@ApiTags('internal')
@Controller('internal')
@Internal()
export class InternalSourcesController {
    constructor(private readonly service: SourcesService) {}

    @Get('raw/:id')
    @ApiOperation({
        summary: 'A raw item with its text and everything the reader received (service token)',
    })
    @ApiOkResponse({
        standardSchema: rawItemFullSchema,
    })
    @ApiErrors(401, 404)
    item(@Param('id', uuid()) id: string) {
        return this.service.full(id)
    }
}
