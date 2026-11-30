---
name: generate-stack-api-docs
description:
  Generate or refresh API.md references for registered HTTP API functions in this monorepo's Serverless stacks. Scans
  all stacks by default and writes stacks/<stack>/docs/API.md for each selected stack.
---

# Generate stack API docs

## Discover routes

- From the repository root, inspect the working tree and applicable repository instructions. Scan direct children of
  `stacks/` with a Serverless configuration, or limit the scan to the stacks named by the user.
- Start from each stack's `serverless.ts` and follow its exported `functions` map through imports and spreads. Resolve
  the stack's `@/` alias and inspect registration helpers (such as `createCognitoAuthorizedApiFunction` in
  `packages/libs`) for HTTP event shape and handler filename defaults.
- Collect every registered HTTP event, including diagnostic routes. Trace stage-specific additions and removals through
  the final exported configuration. Resolve local route constants, preserve exact paths and parameter names, and record
  each method for functions with multiple HTTP events. Use the final function map when keys are overridden. Exclude
  direct invocation tasks, queue consumers, schedules, and handler files with no registered HTTP event.
- Inspect source statically. Do not execute stack configurations, load environment files, call APIs, or contact AWS.
  Record unresolved registrations and stage conditions from source rather than guessing a method, path, or authorizer.

## Write the references

Create `stacks/<stack>/docs/API.md` for each selected stack. Keep refreshes deterministic and preserve applicable
hand-written notes. State when no HTTP routes are registered or discovery is incomplete.

Use these sections in order.

1. **Base URLs**. List dev and prod separately, including the stage prefix. Use confirmed deployed URLs when supplied or
   recorded in authoritative project material. If API IDs are unavailable, show stage-specific API Gateway URL templates
   and the read-only CloudFormation lookup using the stack name and region from configuration. Keep placeholders visibly
   distinct from confirmed URLs.
2. **Route index**. Include method, exact path, Serverless function key, and gateway authorization. Add a stage column
   when availability differs. Resolve handler filenames and verify exports during discovery.
3. **API details**. Put each route in one table row with path parameters, query parameters, JSON body, and behavior and
   responses. Mark required and optional inputs, defaults, custom headers, validation, permissions, ownership, and known
   side effects. Use source links when schemas or projections are substantial. Keep any shared request syntax with this
   table.
4. **Curl commands**. Provide one labeled, standalone command per route. Use the stage’s `BASE_URL`, a placeholder
   token, URL-encoded path and query values, and schema-valid sample JSON with the appropriate content type where a body
   is required. Label stage restrictions and use placeholders for existing records, versions, and sensitive values. Keep
   real tokens, credentials, and account data out of the docs.

Derive request and response details from the handler’s runtime parsers, response formatter, and directly relevant
services. Refresh stale entries when registrations change. Keep edits limited to the selected stacks’ API.md files.

## Verify coverage

Reconcile each route index with its effective registrations by function key, HTTP method, and path. Check that the
details table and curl examples cover the same routes, stage conditions, and required inputs. Check shell syntax locally
without making live requests. Review relative links, duplicate method/path pairs, and whitespace. Report generated
paths, route counts, and unresolved routes or base URLs.
