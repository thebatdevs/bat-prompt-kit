# Coding Standard

This document describes how we write code in the stock-finance serverless monorepo. It covers the rules a reviewer
checks on every pull request. For the reasons behind them and for the full set of options, see:

- [`CLAUDE.md`](../../CLAUDE.md): commands, architecture, naming
- [`.claude/rules/coding-rules.md`](../../.claude/rules/coding-rules.md): team rules (these win on a conflict)
- [`.agents/rules/ts.engineering-standard.md`](../../.agents/rules/ts.engineering-standard.md): the general engineering
  standard
- [`doc/architecture.md`](../architecture.md), [`doc/stacks.md`](../stacks.md),
  [`doc/permissions.md`](../permissions.md)

**MUST** means required. **SHOULD** means the default; a different choice needs a reason in the PR. **MAY** is optional.

The reference implementation is the `payment-method` entity in `stacks/admin-config`. When this document and that code
agree, copy the code. When they disagree, this document wins and the code should be fixed.

---

## 1. Before you open a PR

```bash
vp run --workspace-root check     # format + types + lint + tests + check:stacks (same as CI)
```

- MUST pass `vp run --workspace-root check`. CI runs the same command on every push to `main`.
- MUST run `vp run -F <stack-pkg>... build` after changing anything `serverless.ts` imports at config time
  (`serverless-config`, `libs`). `serverless.ts` reads `dist/`, not source.
- MUST NOT write new tests unless someone asked for them. MUST update existing tests that your change breaks.
- MUST update the stack's Postman collection (`stacks/<stack>/utility/postman/`) when a route or request body changes.
- MUST update `stacks/<stack>/utility/iam/runtime.permissions.json` when code starts using another table, index, Lambda,
  queue, or SSM parameter. Use the `update-stack-iam-policy` skill or follow its README.
- MUST add a new permission to `PERMISSIONS` and to `doc/permissions.md` in the same PR.

---

## 2. Formatting and tooling

The formatter (Oxfmt) and linter (Oxlint) are configured in [`vite.config.ts`](../../vite.config.ts). Do not change
their settings to make an error go away.

| Setting         | Value                        |
| --------------- | ---------------------------- |
| Line width      | 120                          |
| Indent          | 2 spaces                     |
| Quotes          | single                       |
| Semicolons      | yes                          |
| Trailing commas | `es5`                        |
| Line endings    | LF                           |
| Unused names    | prefix with `_` (`_groups`)  |
| `==`            | not allowed except `== null` |
| `console.*`     | not allowed outside scripts  |

- MUST keep TypeScript strict. Use `unknown` and narrow it; do not use `any` or `as` to silence an error.
- MUST import a stack's own code through `@/`. `./src/...` and `../...` imports are lint errors.
- MUST import shared code from its public package name (`@motforex-monorepo-packages/libs`), never from another
  package's `src/` path, and never from another stack.
- MUST add third-party dependencies to the `catalog:` block of `pnpm-workspace.yaml` and reference them as
  `"zod": "catalog:"`. A raw version range can install two copies of one library.
- MUST NOT import `@middy/*` directly. Use the handler factories in `libs`.
- SHOULD keep each source file under 250 lines. Split a large file by responsibility, not by squeezing lines.

---

## 3. Stack layout

Every deployable stack follows the same tree. Only create the folders and files the feature needs.

```text
stacks/<audience>-<name>/
  serverless.ts                       # one defineServerlessStack() call
  .env.example                        # every deploy-time variable, documented
  src/
    constants/index.ts                # env-var NAME constants (DYNAMO_<ENTITY>_TABLE, ...)
    types/<entity>.ts                 # stack-local request/param types derived from shared schemas
    functions/
      api/<entity>/
        index.ts                      # route registration: APIS_<ENTITY>
        <verb>-<entity>.ts            # one handler per file
      tasks/<entity>/
        index.ts                      # private Lambdas and schedules: TASKS_<ENTITY>
        <task-name>.ts
    services/<entity>/
      <entity>-get.ts                 # reads: by id, query, table description
      <entity>-create.ts              # create rules and server-owned fields
      <entity>-update.ts              # edits, status changes
      <entity>-validation.ts          # shared business checks, when needed
    repository/<entity>.repository.ts # DynamoDB commands for one entity
  utility/
    iam/                              # runtime.permissions.json, trust policy, README
    postman/                          # Postman collection for this stack
```

- MUST give each stored entity its own repository file. Do not write a generic repository that picks a table from a
  string or a map.
- MUST split services by operation group (`-get`, `-create`, `-update`). Do not put all CRUD in `<entity>.ts`, and do
  not create one service file per endpoint.
- Stack directories are short: `admin-config`, not `stock-finance-admin-config-service`. The naming helpers add the
  product, stage, and suffix.

---

## 4. Layering

```text
functions (transport) → services (business rules) → repository (DynamoDB)
```

| Layer      | Owns                                                                                                       | Does not                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Handler    | Parse path/body/query, read the caller identity, permission check, call one service                        | Build DynamoDB expressions, hold business rules |
| Service    | Business rules, status transitions, server-owned fields, audit values, order of side effects               | Build DynamoDB commands                         |
| Repository | Table name lookup, keys, indexes, conditions, pagination, mapping `ConditionalCheckFailedException` to 409 | Decide if "not found" is an error               |

- MUST keep handlers short (about a dozen lines). More than that means business logic has leaked into the handler.
- MUST have the repository return `undefined` for a missing record. The service decides whether that is a 404.
- MUST validate what DynamoDB returns against the entity schema (or the picked projection schema) in the repository.
- Before writing a new helper, look for a service that already does the job, such as
  `getValid<Entity>({ id, status, updatedAt })`. Reuse it even if its error message is less specific.
- Change a repository only when the existing one cannot support the access pattern. Make the smallest change and say why
  in the PR.

---

## 5. Handlers

### Registration (`functions/api/<entity>/index.ts`)

```ts
export const APIS_PAYMENT_METHOD = {
  updatePaymentMethod: createCognitoAuthorizedApiFunction({
    directory: __dirname,
    handlerFn: 'updatePaymentMethod', // must match the export name
    handlerPath: 'update-payment-method', // file name without .ts
    http: { method: 'PATCH', path: '/v1/payment-methods/{id}', authorizer: adminAuthorizer },
  }),
};
```

- The object key becomes the Lambda name (`{stage}-{app}-{key}`). Keep it camelCase and keep the full Lambda name under
  64 characters; `defineServerlessStack` rejects longer names.
- Routes are versioned and plural: `/v1/<entities>`.
- Private Lambdas and schedules use `createDefaultFunction` in `functions/tasks/<entity>/index.ts` and have no HTTP
  event.
- Test-only routes are wrapped in `localOnlyFunctions(...)` so they never deploy.

### Handler body

```ts
/**
 * Updates editable payment method fields with an optimistic-lock check.
 *
 * Process:
 * 1. Reads the caller and validates the route ID and the request body.
 * 2. Passes the request to the update service with the caller as the actor.
 *
 * @param event - Cognito-authorized API Gateway request.
 * @returns The changed fields plus the ID and update audit fields
 * @throws CustomError when validation, the version check, or persistence fails
 */
export const updatePaymentMethod: HttpHandler<unknown> = createHttpHandler(async (event) => {
  const { email, groups: _groups } = extractMetadataAndAuthorizationFromEvent(event);
  // assertPermission(groups, 'payment-methods:update', PERMISSIONS);
  const { id } = paymentMethodIdParamsSch.parse(event.pathParameters);
  const request = patchPaymentMethodReqSch.parse(event.body);
  return await updatePaymentMethodSrv({ id, request, actor: email });
});
```

- MUST wrap every handler in a factory: `createHttpHandler` (admin), `createI18nHttpHandler` (client),
  `createTaskHandler` (schedules, SQS consumers, private Lambdas). The factory formats success and error responses and
  logs under the function name. A handler returns the service result; it does not build a response.
- MUST parse every input with a Zod schema (`.parse(event.pathParameters)`, `.parse(event.body)`). A type assertion is
  not validation.
- MUST take the actor (`email`) and owner (`sub`) from the authorizer claims, never from the request body.
- When a handler name collides with the service name, import the service with an `Srv` or `Service` alias.

### Admin vs client

|              | `admin-*` stacks              | `client-*` stacks                                                        |
| ------------ | ----------------------------- | ------------------------------------------------------------------------ |
| Authorizer   | `adminAuthorizer`             | `clientAuthorizer`                                                       |
| Pool ARN env | `COGNITO_ADMIN_USER_POOL_ARN` | `COGNITO_CLIENT_USER_POOL_ARN`                                           |
| Identity     | `email`, `groups`             | `sub`                                                                    |
| Access check | permission (see below)        | ownership: `ownerId === sub` on every read and write                     |
| Error text   | plain English                 | a locale key present in **both** `locales/en.json` and `locales/mn.json` |

**Permission checks are commented out for now.** Every admin handler still declares its permission so turning them on
later means uncommenting one line:

```ts
const { groups: _groups, email } = extractMetadataAndAuthorizationFromEvent(event);
// assertPermission(groups, 'deposit-matches:execute', PERMISSIONS);
```

Add the permission to `packages/schemas/src/main/permissions.constants.ts` and `doc/permissions.md`. Do not mix
`assertPermission` and the central `verifyPermission` style inside one stack.

### Admin read routes for an entity

| Handler                | Route                           | Service                |
| ---------------------- | ------------------------------- | ---------------------- |
| `get<Entity>TableDesc` | `GET /v1/<entities>/table-desc` | `get<Entity>TableDesc` |
| `get<Entity>ById`      | `GET /v1/<entities>/{id}`       | `get<Entity>ById`      |
| `query<Entity>`        | `GET /v1/<entities>`            | `query<Entity>`        |

- Name the collection route `query<Entity>`, never `list<Entities>`.
- Parse the query string with `getCustomQueryInputFromApiGatewayEvent` from `aws-dynamodb`. Do not write a custom
  query-string schema or cursor format.
- The query route returns summaries. Declare `<entity>SummarySch` and `<ENTITY>_SUMMARY_ATTRIBUTES` in the entity's
  `*.utility.types.ts` and always pass those attributes from the server. The client cannot choose its own projection.

```ts
const query = getCustomQueryInputFromApiGatewayEvent(event, {
  indexName: 'status-createdAt-index',
  partitionKeys: { status: STATUS_ACTIVE },
  attributes: [...PAYMENT_METHOD_SUMMARY_ATTRIBUTES],
});
return await queryPaymentMethodSrv(query);
```

---

## 6. Schemas and types

Shared schemas live in `packages/schemas/src/<domain>/`:

| File                        | Contains                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `<entity>.types.ts`         | The stored schema (`<entity>Sch`) and `<Entity>`, `Prt<Entity>`, `Opt<Entity>`, `OptPrt<Entity>` |
| `<entity>.utility.types.ts` | Request, summary, criteria and path-param schemas derived from the stored schema                 |
| `<domain>.constants.ts`     | Enum values and other constants                                                                  |

- MUST name schemas `<thing>Sch` and infer the type with `z.infer`:
  `export type PaymentMethod = z.infer<typeof paymentMethodSch>`.
- MUST derive request schemas from the stored schema with `.pick()`, `.omit()`, `.partial()`, `.extend()` so they cannot
  drift. Mark them `.strict()` so unknown fields are rejected.
- MUST keep `id`, `status`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy` server-owned in create and patch
  requests, unless the operation explicitly allows one of them.
- MUST keep omitted fields unchanged on PATCH. Use `.partial()` and filter out `undefined` before writing. If a field
  has a create default, use `.removeDefault().optional()` so a patch does not reset it.
- MUST require `expectedUpdatedAt` on every update request (optimistic locking, see §8).
- A status change (approve, reject, cancel) gets its own route and its own request schema. A generic PATCH must not be
  able to change `status`.
- Contracts used by only one stack go in that stack's `src/types/<entity>.ts`. Shared packages never import stack code.
- When a function declaration would exceed 120 characters, add a named param type
  (`export type SolveDepositMatchParams = DepositMatchAdminActionParams & SolveDepositMatchReq;`) instead of an inline
  intersection.

---

## 7. Services

```ts
export async function updatePaymentMethod(params: UpdatePaymentMethodParams): Promise<PaymentMethodUpdateResult> {
  try {
    const id = paymentMethodSch.shape.id.parse(params.id);
    const { expectedUpdatedAt, ...changes } = patchPaymentMethodReqSch.parse(params.request);
    const editable = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    const current = await getEditablePaymentMethodById(id, expectedUpdatedAt);
    validatePaymentMethodConfiguration(paymentMethodSch.parse({ ...current, ...editable }));
    const item = { ...editable, id, ...getPaymentMethodUpdateAudit(current, params.actor) };
    return await updateStoredPaymentMethod({ item, expectedUpdatedAt });
  } catch (error: unknown) {
    return logErrorMessage(error, 'updatePaymentMethod');
  }
}
```

- MUST wrap each exported service function in
  `try { ... } catch (error: unknown) { return logErrorMessage(error, '<fnName>'); }`. `logErrorMessage` logs and
  rethrows and returns `never`, so nothing comes after it.
- MUST use at most **one** `try/catch` per function. Never nest a `try`. If a step needs its own handling (for example,
  sending an alert before rethrowing), move it into its own function with its own single catch.
- MUST `await` inside the `try` (`return await ...`), or the catch never sees the rejection.
- MUST run dependent steps in order. Use `Promise.all` only for independent work, and know what happens if one fails.
- MUST NOT swallow an error, replace it with a success value, or lose its status code.
- Name reads `get<Entity>ById`, `query<Entity>`, `get<Entity>TableDesc`, `getValid<Entity>`. Do not use `list`.
- Prefer one object parameter when a function takes several related or same-typed arguments.

---

## 8. Repositories and DynamoDB

- MUST resolve the table name **inside** each function:
  `const tableName = getRequiredEnvVar(DYNAMO_PAYMENT_METHOD_TABLE);`. A module-scope read turns a missing variable into
  an opaque `Runtime.ImportModuleError` on cold start.
- MUST use the shared helpers from `aws-dynamodb` (`getRecordFromDynamoByKey`, `queryRecordFromDynamo`,
  `queryAllRecordsFromDynamo`, `createRecordOnDynamo`, `updateRecordOnDynamo`, `getTableDescFromDynamo`, ...). Do not
  create SDK clients in a stack.
- MUST end each repository catch with `return rethrow('<fnName>', tableName, error)`, or an entity-specific wrapper that
  maps `ConditionalCheckFailedException` to `CustomError(..., 409)` and keeps the original as `cause`.
- MUST create with a `notExists` condition so a create never overwrites a record.
- MUST guard every update and delete on existence and version:

  ```ts
  condition: {
    and: [
      { attr: 'id', exists: true },
      { attr: 'updatedAt', eq: expectedUpdatedAt },
    ],
  },
  ```

  A read followed by an unconditional write is not safe under concurrency. An update must never upsert a missing record.

- MUST use Query on a key or GSI. A Scan needs a written reason and a bounded `limit` (1–100).
- MUST declare every GSI a query uses in `serverless.ts` with `createDynamoTableResource`. Name it
  `{hash}-{range}-index` (`status-createdAt-index`, `typeStatus-createdAt-index`).
- Projections are chosen by the server, as an `attributes` array. Validate projected rows against
  `<entity>Sch.pick(...)`, not the full schema.
- A page can come back with zero items and a `lastEvaluatedKey`. Do not treat an empty page as the end.
- Text search uses `like()`, `startsWith()`, or `likeFromParams` with an allow-list of attributes.
  `{ ignoreCase: true }` needs a stored `<attr>Lower` column written with `toSearchKey()`.
- Timestamps are Unix **milliseconds** (`unixTimestampSch`). Money uses the shared decimal schemas
  (`twoDecimalsNumSch`); do not multiply by magic numbers.

---

## 9. Errors and logging

- MUST throw `CustomError(message, statusCode)` for expected failures. A `ZodError` becomes a 400 automatically.

  | Status  | Use for                                        |
  | ------- | ---------------------------------------------- |
  | 400     | invalid input or invalid state transition      |
  | 403     | caller lacks permission or does not own it     |
  | 404     | record not found (decided by the service)      |
  | 409     | version mismatch, duplicate, or condition fail |
  | 501     | an operation that is scaffolded but not built  |
  | 502/504 | a downstream Lambda or API failed or timed out |

- MUST catch as `catch (error: unknown)` and keep the original error (or set it as `cause`) when translating.
- MUST log with the winston `logger` from `libs`. Never `console.*`.
- MUST NOT log secrets, tokens, or full personal records. Never return stack traces to the caller.
- Client-facing error messages are locale keys (`errorNotFound`) defined in both locale files.

---

## 10. Configuration and secrets

- MUST NOT read `process.env.X` at runtime. Declare the name in `src/constants/index.ts` and read it with
  `getRequiredEnvVar(NAME)` inside the function that needs it.
- MUST read deploy-time variables in `serverless.ts` through `loadServerlessEnv({ ... })` with a Zod schema, and list
  each one in `.env.example`.
- MUST read secrets from SSM with `buildSsmReferenceOrEnv` or `ALERT_SSM`. Never commit a secret or put one in a
  fixture.
- MUST create SDK clients through `lazySingleton`.

---

## 11. `serverless.ts`

```ts
export default defineServerlessStack({
  app: buildAppName('admin-config'),
  offline: 'admin-config',
  functions: { ...localOnlyFunctions(APIS_TEST), ...APIS_PAYMENT_METHOD, ...TASKS_CUSTOM_CONFIG },
  environment: { DYNAMO_PAYMENT_METHOD_TABLE: paymentMethodTable },
  resources: { Resources: { PaymentMethodTable: createDynamoTableResource({ ... }) } },
});
```

- MUST be a single `defineServerlessStack` call. Runtime, region, arm64, memory, timeout, VPC, IAM role, API Gateway,
  esbuild, and log retention come from `serverless-config`. Do not redeclare them.
- Use the `provider` escape hatch only for a real per-stack override, with a comment explaining why.
- MUST build every resource name with a helper (`buildAppName`, `buildProjectTableName`, `buildSqsQueueName`,
  `buildS3BucketName`, `buildSsmReference`, `buildLambdaFunctionName`). Never hard-code a name.
- MUST declare tables, queues, and buckets here (`createDynamoTableResource`, `createFifoQueueWithDlqResources`,
  `createPrivateBucketResource`), never in the AWS console.
- MUST register the stack's offline port in `packages/serverless-config/src/offline-ports.ts`.

---

## 12. Cross-stack calls

- MUST read another stack's data through its private Lambda, never through its table.
- The callee is a task (`createTaskHandler`) with no HTTP event, and parses its input with a Zod schema.
- The caller invokes it with `invokeLambdaFn`, reads the function name from an env var, maps a non-200 status to a
  `CustomError`, and validates the response body with a schema.
- If the caller sets a deadline and it passes, report the outcome as unknown (504). The remote call may still have
  succeeded, so do not treat it as a failure or retry a non-idempotent action.
- Deploy the callee before the caller.

---

## 13. JSDoc

Every function gets a JSDoc block in this shape:

```ts
/**
 * Updates a withdraw request after validating its status transition.
 *
 * Process:
 * 1. Reads the request and checks that the transition is allowed.
 * 2. Saves the new status with a version guard.
 * 3. Returns the saved request.
 *
 * @param params - The request ID, target status, expected version, and actor.
 * @returns The validated updated request
 * @throws CustomError when the request is missing or the transition is invalid
 */
```

1. One sentence saying what the function does.
2. A `Process:` heading with numbered steps. Write `Process:`, not `Process flow:`. (Older code still says
   `Process flow:`; change it when you edit that function.)
3. One `@param name - description.` per parameter, in signature order.
4. `@returns` describing what comes back, including when it can be absent.
5. `@throws CustomError when ...`, with no braces around the type.

Mention units (milliseconds, USD), side effects, and concurrency when they matter. Do not restate the TypeScript types.
Update the comment when the behavior changes.

---

## 14. Naming summary

| Thing                  | Convention                                  | Example                                              |
| ---------------------- | ------------------------------------------- | ---------------------------------------------------- |
| Files and folders      | kebab-case                                  | `payment-method-update.ts`                           |
| Functions, variables   | camelCase, verb first                       | `getPaymentMethodById`                               |
| Types                  | PascalCase                                  | `PaymentMethodUpdateResult`                          |
| Zod schemas            | camelCase + `Sch`                           | `patchPaymentMethodReqSch`                           |
| Constants, env names   | UPPER_SNAKE_CASE                            | `DYNAMO_PAYMENT_METHOD_TABLE`                        |
| Route groups           | `APIS_<ENTITY>`, `TASKS_<ENTITY>`           | `APIS_PAYMENT_METHOD`                                |
| Permissions            | `<entities>:<action>`                       | `payment-methods:update`                             |
| Request / params types | `<Verb><Entity>Req`, `<Verb><Entity>Params` | `PatchPaymentMethodReq`, `UpdatePaymentMethodParams` |
| GSIs                   | `{hash}-{range}-index`                      | `status-createdAt-index`                             |

---

## 15. Review checklist

- [ ] `vp run --workspace-root check` passes.
- [ ] Handler → service → repository; the handler only parses, checks, and delegates.
- [ ] Every input is parsed with a Zod schema derived from the stored schema.
- [ ] Every update/delete is guarded on `updatedAt` and maps a failed condition to 409.
- [ ] No `process.env`, `console.*`, hard-coded resource names, or module-scope env reads.
- [ ] One `try/catch` per function, ending with `logErrorMessage` (service) or `rethrow` (repository).
- [ ] Every function has a JSDoc block in the §13 format.
- [ ] Admin: permission declared, added to `PERMISSIONS` and `doc/permissions.md`, check commented out.
- [ ] Client: ownership checked; error keys present in `en.json` and `mn.json`.
- [ ] New GSIs, tables, and env vars are in `serverless.ts` and `.env.example`.
- [ ] IAM runtime policy and Postman collection updated.
- [ ] No new tests unless they were requested; existing tests still pass.
