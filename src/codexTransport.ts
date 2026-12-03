import { z } from 'zod';
import { idSchema, MAX_CATALOG_ENTRIES } from '@pairbridge/protocol';

export const listInput = z.strictObject({
 scopeId: idSchema.optional(),
 directoryId: idSchema.default('root'),
 cursor: z.number().int().min(0).max(MAX_CATALOG_ENTRIES).default(0)
});
export const readInput = z.strictObject({
 scopeId: idSchema,
 fileId: idSchema,
 generation: idSchema,
 startLine: z.number().int().min(1).max(262145).default(1),
 startColumn: z.number().int().min(1).max(262145).default(1),
 endLine: z.number().int().min(1).max(262145).optional()
});
export const bridgeRequest = z.discriminatedUnion('tool', [
 z.strictObject({ tool: z.literal('list_shared_files'), input: listInput }),
 z.strictObject({ tool: z.literal('read_shared_file'), input: readInput })
]);
export type BridgeRequest = z.infer<typeof bridgeRequest>;
export const MAX_READ_LINES = 200;
export const MAX_RESULT_BYTES = 32768;
