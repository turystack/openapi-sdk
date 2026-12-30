<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/openapi-sdk</h1>
  <p>Generates a TypeScript SDK with no dependencies from any OpenAPI document.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/openapi-sdk"><img src="https://img.shields.io/npm/v/@turystack/openapi-sdk" alt="npm version" /></a>
    <a href="https://github.com/turystack/openapi-sdk/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/openapi-sdk/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/openapi-sdk/actions/workflows/tests.yml"><img src="https://github.com/turystack/openapi-sdk/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/openapi-sdk/actions/workflows/build.yml"><img src="https://github.com/turystack/openapi-sdk/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/openapi-sdk/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/openapi-sdk/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/openapi-sdk">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/openapi-sdk">npm</a> ·
    <a href="https://github.com/turystack/openapi-sdk/issues">Issues</a>
  </p>
</div>

## What it solves

Generates a dependency-free TypeScript SDK from any OpenAPI document, called as `sdk.tag.operation()`.

- **Calls that read like the API:** `sdk.tag.operation()`.
- **A file or a URL** as the input.
- **Optional Zod checks** on requests, responses and errors, with a strict mode for test suites.

## Installation

```bash
pnpm add -D @turystack/openapi-sdk
```

`zod` is needed only when the config sets `validate`.

## Usage

```ts
// openapi-sdk.config.ts
import { defineSdk } from '@turystack/openapi-sdk'

export default defineSdk({
  name: 'acme',
  input: '../../apps/api/openapi/console.json', // a file path or an http(s) URL
  output: './src/~sdk',
})
```

```json
"scripts": {
  "predev": "openapi-sdk generate",
  "prebuild": "openapi-sdk generate"
}
```

```ts
import { createAcme } from '@/~sdk'

const acme = createAcme({ baseURL: process.env.API_BASE_URL! })
const coupon = await acme.coupon.create({ body: { code: 'X10' } })
```

## Next.js

Turbopack does not take a `.js` import for a `.ts` file. `importExtension: 'none'` writes the imports between the generated files without the extension:

```ts
defineSdk({
  name: 'acme',
  input: '../api/openapi/public.json',
  output: './src/~sdk',
  importExtension: 'none',
})
```

## Validation

`validate` turns on zod checks: `'request'`, `'response'`, `true` (both), or an object.

```ts
defineSdk({
  name: 'acme',
  input: '../../apps/api/openapi/console.json',
  output: './src/~sdk',
  // e2e: a body that breaks the contract fails the call
  validate: { request: true, response: true, errors: true, strict: true },
})
```

- `errors`: checks every declared non-2xx body (by status, `4XX` or `default`); a mismatch throws `AcmeValidationError` with the operation, status and issues.
- `strict`: a checked body with a key the document does not declare throws, naming each path (`seller.secret`, `items[0].token`), and the call resolves the body as sent, not the parsed copy. Alone it turns `response` on. A key is declared when any `anyOf`/`oneOf` option the body matches declares it. A body is checked by its status, then its range (`2XX`), then `default`.
- Without `strict`, a success body resolves the parsed copy (defaults filled, undeclared keys dropped) and a mismatch throws the zod error, exactly as `'response'` always did.

## Documentation

Options, naming rules, return modes and examples:

**https://tury.dev/libs/openapi-sdk**

## Development

```bash
pnpm install
pnpm typecheck
pnpm check
pnpm test
pnpm build
```

## License

[MIT](https://github.com/turystack/openapi-sdk/blob/main/LICENSE) © Turystack
