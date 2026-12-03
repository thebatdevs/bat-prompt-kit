# Coding Standard (agent edition)

Adds to `CLAUDE.md` and `.claude/rules/coding-rules.md`; does not repeat them. On conflict: coding-rules > this file >
CLAUDE.md. Reference implementation: `payment-method` in `stacks/admin-config` (handler, service, repository) and
`packages/schemas/src/custom-config/payment-method*.ts` (schemas). Copy its shape.

## Files

```text
src/constants/index.ts                 env-var NAME constants: DYNAMO_<ENTITY>_TABLE = 'DYNAMO_<ENTITY>_TABLE'
src/types/<entity>.ts                  stack-only contracts and *Params types
src/functions/api/<entity>/index.ts    APIS_<ENTITY> = { <handlerFn>: createCognitoAuthorizedApiFunction({...}) }
src/functions/api/<entity>/<verb>-<entity>.ts      one exported handler per file
src/functions/tasks/<entity>/index.ts  TASKS_<ENTITY> = { ...: createDefaultFunction({...}) }  (no HTTP event)
src/services/<entity>/<entity>-<op>.ts op = get | create | update | validation | cancel | execute | ...
src/repository/<entity>.repository.ts  one file per stored entity
utility/iam/runtime.permissions.json   update when code touches a new table, index, Lambda, queue or SSM path
utility/postman/*.postman_collection.json  update when a route or body changes
```

- `handlerPath` = file name without `.ts`; `handlerFn` = export name = object key = Lambda name suffix.
- Test routes: `...localOnlyFunctions(APIS_TEST)` in `serverless.ts`; never deployed.
- No generic repository keyed by entity string. No all-CRUD `<entity>.ts` service. No one-service-file-per-route.
- Keep files under ~250 lines.

## Schemas (`packages/schemas/src/<domain>/`)

- `<entity>.types.ts`: stored `<entity>Sch` + types `<Entity>`, `Prt<Entity>`, `Opt<Entity>`, `OptPrt<Entity>`.
- `<entity>.utility.types.ts`: `create<Entity>ReqSch` (stored schema `.omit()` of `id` and audit fields, `.strict()`),
  `patch<Entity>ReqSch` (create `.partial().extend({ expectedUpdatedAt: unixTimestampSch }).strict()` + refine "at least
  one field"), `<entity>SummarySch` + `<ENTITY>_SUMMARY_ATTRIBUTES` (`as const satisfies`), `<entity>IdParamsSch`,
  `Update<Entity>Params = { id; request; actor }`.
- Schema names end in `Sch`; types come from `z.infer` (requests also export `z.input` as `...Input`).
- Server owns `id`, `status`, `createdAt/By`, `updatedAt/By`. Status changes get their own route and schema.
- PATCH keeps omitted fields: drop `undefined` entries before writing; `.removeDefault().optional()` on defaulted
  fields.
- Timestamps: Unix milliseconds (`unixTimestampSch`, 13 digits). Money: shared decimal schemas such as
  `twoDecimalsNumSch`.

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

- All HTTP handlers (admin and client) use `createHttpHandler`; tasks use `createTaskHandler`.
- Admin: actor = `email`. Client: owner = `sub`; the service checks ownership. Never take either from the body.
- Permission names: `<entities>:<action>` (`payment-methods:read|create|update`).
- Alias the service import (`...Srv` / `...Service`) when it shares the handler's name.
- Query route:
  `getCustomQueryInputFromApiGatewayEvent(event, { indexName, partitionKeys, attributes: [...<ENTITY>_SUMMARY_ATTRIBUTES] })`.

## Services

- Return a domain error for absence: repository returns `undefined`, service throws
  `CustomError('<Entity> not found', 404)`.
- Table description service throws `CustomError(..., 500)` when `response.Table` is missing.
- Update flow: parse id and patch → read current and check version (`getValid<Entity>` / `getEditable<Entity>ById`) →
  validate the merged record → add audit fields (`updatedAt` must be greater than `expectedUpdatedAt`) → conditional
  repository update.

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

- Catch ends with `rethrow(fnName, tableName, error)` from `libs` (not `logErrorMessage`). Writes use a
  `rethrow<Entity>WriteError` that turns `ConditionalCheckFailedException` into `CustomError(..., 409)` with `cause`.
- Commands only through `aws-dynamodb` helpers: `getRecordFromDynamoByKey`, `queryRecordFromDynamo`,
  `queryAllRecordsFromDynamo`, `scanRecordsFromDynamo`, `createRecordOnDynamo`, `updateRecordOnDynamo`,
  `deleteRecordOnDynamo`, `getTableDescFromDynamo`.
- Create: `condition: { attr: 'id', notExists: true }`.
- Update: `condition: { and: [{ attr: 'id', exists: true }, { attr: 'updatedAt', eq: expectedUpdatedAt }] }`,
  `returnValues: 'UPDATED_NEW'`. Never upsert.
- Projections: `attributes` array only (reject `projectionExpression`); parse rows with `<entity>Sch.pick(mask)`.
- Query page result: `{ items, count, lastEvaluatedKey }`. An empty page can still have a cursor.
- Scan only when no index fits; say why in JSDoc and bound `limit`.
- Table name in `serverless.ts`: `buildProjectTableName('<entity>', ...)`. GSIs: `status-createdAt-index`; composite
  hash keys join names (`typeStatus-createdAt-index`).

## Cross-stack private Lambdas

- Callee: `functions/tasks/...`, `createTaskHandler`, Zod-parses the event, validates a time-based `secret`.
- Caller: Lambda name from an env var, `invokeLambdaFn(name, { ...payload, secret: encryptSecret(Date.now(), key) })`,
  non-200 → `CustomError` with that status (502 if not 4xx/5xx), `safeParse` the body (502 on mismatch).
- With a deadline: on timeout throw 504 and treat the outcome as unknown. Never retry a non-idempotent call.
- Example: `stacks/admin-bank/src/services/deposit-request/deposit-request-private.ts`.

## Error status codes

400 bad input or transition · 403 forbidden/not owner · 404 not found (service decides) · 409
version/condition/duplicate · 500 missing expected metadata · 501 scaffolded, not built · 502 bad downstream response ·
504 downstream timeout.

## Known drift (do not copy)

- ~240 JSDoc blocks say `Process flow:`; write `Process:` and fix blocks you touch.
- Some handlers comment the check as `// if (process.env.STAGE === 'prod') assertPermission(...)`; use the plain
  commented `assertPermission` line.
- `stacks/admin-deposit/src/repository/payment-method.ts` lacks the `.repository` suffix.
- CLAUDE.md mentions `createI18nHttpHandler`, `toSearchKey` and `likeFromParams` for client stacks: the first is unused
  outside test handlers and the other two do not exist. Do not use them.
