---
paths:
  - 'stacks/**/*.ts'
  - 'packages/**/*.ts'
  - 'template/**/*.ts'
---

# Coding Standard

Self-contained rules for `@motforex-monorepo-packages` Serverless monorepos. Wins over generic guidance.

## Scope of a change

- Generate only what the task needs: no extra function, type, schema, file or abstraction.
- Reuse before writing: look for an existing service (e.g. `getValid<Entity>({ id, status, updatedAt })`) or shared
  helper and use it, even if its error is less specific.
- Change a repository only when it cannot support the access pattern; make the smallest change and say why.
- No new tests unless asked. Fix existing tests a change breaks.
- Done = `vp run --workspace-root check` passes. After changing anything `serverless.ts` imports at config time, run
  `vp run -F <stack-pkg>... build` (it reads `dist/`).

## Layout

```text
src/constants/index.ts                  env-var NAME constants: DYNAMO_<ENTITY>_TABLE = 'DYNAMO_<ENTITY>_TABLE'
src/types/<entity>.ts                   stack-only contracts and *Params types
src/functions/api/<entity>/index.ts     APIS_<ENTITY> = { <handlerFn>: createCognitoAuthorizedApiFunction({...}) }
src/functions/api/<entity>/<verb>-<entity>.ts   one exported handler per file
src/functions/tasks/<entity>/index.ts   TASKS_<ENTITY> = { ...: createDefaultFunction({...}) }   (no HTTP event)
src/services/<entity>/<entity>-<op>.ts  op = get | create | update | validation | cancel | execute | ...
src/repository/<entity>.repository.ts   one file per stored entity
utility/iam/runtime.permissions.json    update when code touches a new table, index, Lambda, queue or SSM path
utility/postman/                        update when a route or body changes
```

- Direction: handler → service → repository. Handlers parse, authorize, delegate (≈ a dozen lines). Services own
  business rules. Repositories own DynamoDB commands. Never skip a layer.
- `handlerPath` = file name without `.ts`; `handlerFn` = export = object key = Lambda name suffix (≤ 64 chars total).
- Test routes: `...localOnlyFunctions(APIS_TEST)`. No generic repository keyed by entity string; no all-CRUD service
  file.
- Imports of the stack's own code use `@/` (never `./src/` or `../`). Shared code via package name only.
- Files under ~250 lines. Third-party versions only in `pnpm-workspace.yaml` `catalog:` (`"zod": "catalog:"`).
- Never import `@middy/*`, never `console.*`, never `process.env.X` at runtime.

## Schemas (`packages/schemas/src/<domain>/`)

- `<entity>.types.ts`: stored `<entity>Sch` + `<Entity>`, `Prt<Entity>`, `Opt<Entity>`, `OptPrt<Entity>` via `z.infer`.
- `<entity>.utility.types.ts`: `create<Entity>ReqSch` (stored `.omit()` of `id` + audit fields, `.strict()`);
  `patch<Entity>ReqSch` (create `.partial().extend({ expectedUpdatedAt: unixTimestampSch }).strict()` + refine "at least
  one field"); `<entity>SummarySch` + `<ENTITY>_SUMMARY_ATTRIBUTES` (`as const satisfies`); `<entity>IdParamsSch`;
  `Update<Entity>Params = { id; request; actor }`.
- Always derive request schemas from the stored schema (`.pick/.omit/.partial/.extend`). Names end in `Sch`.
- Server owns `id`, `status`, `createdAt/By`, `updatedAt/By`. Status changes get their own route and schema.
- PATCH keeps omitted fields: drop `undefined` entries; use `.removeDefault().optional()` on defaulted fields.
- Timestamps: Unix ms (`unixTimestampSch`). Money: shared decimal schemas (`twoDecimalsNumSch`).
- Declarations fit one line (≤ 120 chars): use a named type (`export type XParams = A & B;`), not an inline
  intersection. Leave it split if fitting needs awkward renames.

## Handlers

```ts
export const updatePaymentMethod: HttpHandler<unknown> = createHttpHandler(async (event) => {
  const { email, groups: _groups } = extractMetadataAndAuthorizationFromEvent(event);
  // assertPermission(groups, 'payment-methods:update', PERMISSIONS);
  const { id } = paymentMethodIdParamsSch.parse(event.pathParameters);
  const request = patchPaymentMethodReqSch.parse(event.body);
  return await updatePaymentMethodSrv({ id, request, actor: email });
});
```

- HTTP handlers use `createHttpHandler`; schedules, SQS consumers and private Lambdas use `createTaskHandler`. Return
  the service result; the factory builds responses and logs.
- Parse every input with Zod. Admin actor = `email`; client owner = `sub` (service checks `ownerId === sub`). Never read
  either from the body.
- Admin authorizer `adminAuthorizer`, client `clientAuthorizer`.
- Permissions `<entities>:<action>`: declare in the handler but keep the check **commented out** (as above); add it to
  `PERMISSIONS` in `packages/schemas/src/main/permissions.constants.ts` and to `doc/permissions.md` (replace the old
  `// if (process.env.STAGE === 'prod') …` form).
- Alias the service import (`...Srv`) when names collide.

Admin read routes per entity:

- `get<Entity>TableDesc` → `GET /v1/<entities>/table-desc`
- `get<Entity>ById` → `GET /v1/<entities>/{id}`
- `query<Entity>` → `GET /v1/<entities>` (never `list<Entities>`), parsed with
  `getCustomQueryInputFromApiGatewayEvent(event, { indexName, partitionKeys, attributes: [...<ENTITY>_SUMMARY_ATTRIBUTES] })`.
  The server always sets the projection; no custom query-string schema or cursor format.

## Services

```ts
export async function rejectDepositMatch(params: RejectDepositMatchParams): Promise<DepositMatch> {
  try {
    const match = await getValidDepositMatch({
      id: params.id,
      status: STATUS_PENDING,
      updatedAt: params.expectedUpdatedAt,
    });
    await rejectDepositRequestByLambda({ id: match.depositRequestId, actor: params.actor, message: params.message });
    return await saveRejectedDepositMatch(match, params);
  } catch (error: unknown) {
    return logErrorMessage(error, 'rejectDepositMatch');
  }
}
```

- Every service: one `try`, `catch (error: unknown)`, `return logErrorMessage(error, '<thisFunctionName>')` (logs,
  rethrows, returns `never`; nothing after it).
- At most one `try/catch` per function, never nested. A step needing its own handling (e.g. alert then rethrow) moves to
  its own function with its own single catch.
- `return await` inside `try`. Dependent steps in order; `Promise.all` only for independent work.
- Repository returns `undefined` for absence; the service throws `CustomError('<Entity> not found', 404)`.
- Update: parse id + patch → read and check version → validate merged record → set audit (`updatedAt` must exceed
  `expectedUpdatedAt`) → conditional repository update.
- Reads are named `get<Entity>ById`, `query<Entity>`, `get<Entity>TableDesc`, `getValid<Entity>`; never `list`.

## Repositories

```ts
export async function getPaymentMethodById(id: number): Promise<PaymentMethod | undefined> {
  const tableName = getRequiredEnvVar(DYNAMO_PAYMENT_METHOD_TABLE);
  try {
    const result = await getRecordFromDynamoByKey({ tableName, key: { id: paymentMethodSch.shape.id.parse(id) } });
    return result.Item === undefined ? undefined : paymentMethodSch.parse(result.Item);
  } catch (error: unknown) {
    return rethrow('getPaymentMethodById', tableName, error);
  }
}
```

- Resolve the table name inside the function, never at module scope (cold-start `ImportModuleError`).
- Catch ends with `rethrow(fnName, tableName, error)`. Writes use `rethrow<Entity>WriteError`, mapping
  `ConditionalCheckFailedException` to `CustomError(..., 409)` with the original as `cause`.
- Only `aws-dynamodb` helpers: `getRecordFromDynamoByKey`, `queryRecordFromDynamo`, `queryAllRecordsFromDynamo`,
  `scanRecordsFromDynamo`, `createRecordOnDynamo`, `updateRecordOnDynamo`, `deleteRecordOnDynamo`,
  `getTableDescFromDynamo`. SDK clients only via `lazySingleton`.
- Create: `condition: { attr: 'id', notExists: true }`.
- Update/delete: `condition: { and: [{ attr: 'id', exists: true }, { attr: 'updatedAt', eq: expectedUpdatedAt }] }`,
  `returnValues: 'UPDATED_NEW'`. Never upsert.
- Validate returned rows: full schema, or `<entity>Sch.pick(mask)` for an `attributes` projection (reject
  `projectionExpression`).
- Query page: `{ items, count, lastEvaluatedKey }`; an empty page can still have a cursor. Scan only when no index fits;
  justify in JSDoc and bound `limit`.

## `serverless.ts` and config

- One `defineServerlessStack({ app: buildAppName('<dir>'), offline: '<dir>', functions, environment, resources })`.
  Runtime, VPC, IAM, API Gateway, esbuild, logs come from `serverless-config`; override `provider` only with a comment.
- Every name via helpers (`buildAppName`, `buildProjectTableName`/`buildDynamoTableName`, `buildSqsQueueName`,
  `buildS3BucketName`, `buildSsmReferenceOrEnv`, `buildLambdaFunctionName`); never hard-coded.
- Resources only via `createDynamoTableResource`, `createFifoQueueWithDlqResources`, `createPrivateBucketResource`.
  Every GSI a query uses is declared there, named `{hash}-{range}-index` (composite hash: `typeStatus-createdAt-index`).
- Runtime vars: name constant + `getRequiredEnvVar(NAME)` inside the function. Deploy-time vars:
  `loadServerlessEnv({...})` with a Zod schema, listed in `.env.example`. Secrets from SSM, never literals.
- New stack port goes in `packages/serverless-config/src/offline-ports.ts`.

## Cross-stack calls

- Never read another stack's table; call its private Lambda. Deploy the callee first.
- Callee: `functions/tasks/...`, `createTaskHandler`, Zod-parses the event, validates a time-based `secret`.
- Caller: name from env var; `invokeLambdaFn(name, { ...payload, secret: encryptSecret(Date.now(), key) })`; non-200 →
  `CustomError` with that status (502 if not 4xx/5xx); `safeParse` the body (502 on mismatch). Deadline passed → 504,
  outcome unknown; never retry a non-idempotent call.

## Errors and logging

- Always `CustomError(message, status)`; `ZodError` maps to 400. Keep the original as `cause` when translating.
- 400 bad input/transition · 403 forbidden/not owner · 404 not found · 409 version/condition/duplicate · 500 missing
  expected metadata · 501 scaffolded, not built · 502 bad downstream response · 504 downstream timeout.
- Log with the `logger` from libs. No secrets, tokens or full personal records in logs or responses.

## JSDoc (every function)

```ts
/**
 * Updates a withdraw request after validating its status transition.
 *
 * Process:
 * 1. Reads the request and checks that the transition is allowed.
 * 2. Saves the new status with a version guard.
 *
 * @param params - The request ID, target status, expected version, and actor.
 * @returns The validated updated request
 * @throws CustomError when the request is missing or the transition is invalid
 */
```

Exactly `Process:` (fix `Process flow:` in code you touch); `@throws` without braces. Note units, side effects and
concurrency when relevant.
