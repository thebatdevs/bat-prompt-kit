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
3. **API details**. Put each route in one table row with path parameters, query parameters, JSON body, JSON body
   example, and behavior and responses. Use an inline, valid JSON example for each route that takes a JSON body,
   including routes where the body is optional. Use an em dash for routes without a request body. Match the curl
   payload, representing dynamic numeric values such as versions with a sample number and explaining what value to
   substitute. Mark required and optional inputs, defaults, custom headers, validation, permissions, ownership, and
   known side effects. Use source links when schemas or projections are substantial.
4. **Query parameters**. When routes accept query parameters, document each route’s supported fields, types, required
   values, defaults, interactions, and examples. Describe shared syntax once and link to the route-specific options from
   API details. Distinguish accepted inputs from options that are ignored or unsupported by the handler or repository.
5. **Zod schemas**. Map every route to its actual path, query, and JSON body validators, plus Zod schemas applied to
   returned data where present. Link each symbol to its declaration or the package entry point for a dependency parser.
   Trace runtime parsing through services and middleware, including composed schemas, transforms, fallback branches, and
   repository scope checks. Include source excerpts for local and workspace request schemas, deduplicated within each
   stack. Use an em dash where no Zod schema applies. Identify returned-data schemas as repository or service validation
   when the HTTP wrapper only serializes the result.
6. **Curl commands**. Provide one labeled, standalone command per route. Use the stage’s `BASE_URL`, a placeholder
   token, URL-encoded path and query values, and schema-valid sample JSON with the appropriate content type where a body
   is required. Label stage restrictions and use placeholders for existing records, versions, and sensitive values. Keep
   real tokens, credentials, and account data out of the docs.

Derive request and response details from the handler’s runtime parsers, response formatter, and directly relevant
services. Refresh stale entries when registrations change. Keep edits limited to the selected stacks’ API.md files.

## Verify coverage

Reconcile each route index with its effective registrations by function key, HTTP method, and path. Check that the
details and Zod tables and curl examples cover the same routes, stage conditions, and required inputs. Verify schema
links and excerpts against the declarations and their runtime call sites. Parse the table’s body examples as JSON and
verify that they match the curl payloads after substituting sample values. Check shell syntax locally without making
live requests. Review relative links, duplicate method/path pairs, and whitespace. Report generated paths, route counts,
and unresolved routes or base URLs.
