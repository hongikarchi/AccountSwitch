import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import type { SetupService } from '../core/setup/service.ts';
import { body, type Routes } from './routes.ts';

/** The item a 건너뛰기 or 다시 시도 is about. */
const itemIn = async (request: IncomingMessage) =>
  z
    .object({ item: z.string().min(1).max(100) })
    .strict()
    .parse(await body(request)).item;

/** Which way a switch was turned. */
const onIn = async (request: IncomingMessage) =>
  z
    .object({ on: z.boolean() })
    .strict()
    .parse(await body(request)).on;

/**
 * The 설치 tab (SPEC 3), with the switches of the two notices (SPEC 3.11). `lowUsageTurned` is told
 * after the notice about a short account was turned on or off.
 */
export const setupRoutes = (setup: SetupService, lowUsageTurned: () => void): Routes => ({
  'GET /api/v1/setup': () => setup.overview(),
  'POST /api/v1/setup/check': async (request) => {
    // The body is optional: { record: true } when the user chose 점검만 (see SetupService.check).
    const input = z
      .object({ record: z.boolean().optional() })
      .strict()
      .parse(request.headers['content-type'] ? await body(request) : {});
    return setup.check(input);
  },
  'GET /api/v1/setup/updates': async (_request, url) => ({
    updates: await setup.updates({ fresh: url.searchParams.get('fresh') === '1' }),
  }),
  'GET /api/v1/setup/run': () => ({ run: setup.runProgress() }),
  'POST /api/v1/setup/run': async (request) => {
    // Item ids are checked against the catalog by the runner.
    const input = z
      .object({
        items: z.array(z.string().min(1).max(100)).min(1).max(100),
        mode: z.enum(['check', 'auto']),
        replace: z.array(z.string().min(1).max(100)).max(100).optional(),
        update: z.boolean().optional(),
      })
      .strict()
      .parse(await body(request));
    return { run: setup.startRun(input) };
  },
  'POST /api/v1/setup/run/skip': async (request) => ({
    run: setup.skipItem(await itemIn(request)),
  }),
  'POST /api/v1/setup/run/retry': async (request) => ({
    run: setup.retryItem(await itemIn(request)),
  }),
  'POST /api/v1/setup/cancel': () => ({ run: setup.cancelRun() }),
  'GET /api/v1/setup/log': () => ({ text: setup.log() }),

  'GET /api/v1/setup/question-news': () => setup.questionNews(),
  'PUT /api/v1/setup/question-news': async (request) => setup.setQuestionNews(await onIn(request)),
  'GET /api/v1/setup/low-usage-notice': () => setup.lowUsageNotice(),
  'PUT /api/v1/setup/low-usage-notice': async (request) => {
    const answer = setup.setLowUsageNotice(await onIn(request));
    lowUsageTurned();
    return answer;
  },
});
