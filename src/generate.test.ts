import { execFile } from 'node:child_process'
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
	dropImportExtensions,
	generate,
	MARKER,
	patchSchemas,
} from '@/generate.js'

const run = promisify(execFile)
const ROOT = path.resolve(__dirname, '..')
const FIXTURE = path.join(__dirname, '__fixtures__/coupons.json')
// Inside the package so the generated `import 'zod'` resolves.
const SCRATCH = path.join(ROOT, '.tmp')

type Received = {
	body: string
	headers: IncomingMessage['headers']
	method: string
	url: string
}

let workDirectory: string
let server: Server
let baseURL: string
let received: Received[] = []

/** Answers by `METHOD /path`, ignoring the query, and records each request. */
const routes: Record<
	string,
	(body: string) => [
		number,
		string?,
		string?,
	]
> = {
	'DELETE /api/v1/coupons/c1': () => [
		204,
	],
	'GET /api/v1/admin/profile': () => [
		200,
		'{"name":"Ada"}',
		'application/json',
	],
	'GET /api/v1/backoffice/profile': () => [
		200,
		'{"name":"Grace"}',
		'application/json',
	],
	'GET /api/v1/coupons': () => [
		200,
		'[{"id":"c1","code":"X10"}]',
		'application/json',
	],
	'GET /api/v1/coupons/missing': () => [
		404,
		'{"code":"not_found"}',
		'application/json',
	],
	'GET /api/v1/coupons/wrong': () => [
		200,
		'{"id":1}',
		'application/json',
	],
	'GET /api/v1/health': () => [
		200,
		'{"ok":true}',
		'application/json',
	],
	'GET /orders/broken-404': () => [
		404,
		'{"message":"gone"}',
		'application/json',
	],
	'GET /orders/gone': () => [
		404,
		'{"code":"not_found"}',
		'application/json',
	],
	'GET /orders/leak': () => [
		200,
		'{"id":"o1","items":[{"sku":"a","token":"t"}],"seller":{"id":"s1","secret":"x"}}',
		'application/json',
	],
	'GET /orders/ok': () => [
		200,
		'{"id":"o1","items":[{"sku":"a"}],"seller":{"id":"s1"}}',
		'application/json',
	],
	'POST /api/v1/coupon-codes/redeem': () => [
		200,
	],
	'POST /api/v1/coupons': (body) => [
		201,
		body.replace('{', '{"id":"c2",'),
		'application/json',
	],
	'POST /api/v1/sessions': () => [
		201,
		'token-123',
		'text/plain',
	],
	'PUT /api/v1/coupons/c1/image': () => [
		204,
	],
}

/** Nested objects and an array, with a declared 404, for the strict checks. */
const ORDERS = {
	components: {
		schemas: {
			Order: {
				properties: {
					id: {
						type: 'string',
					},
					items: {
						items: {
							properties: {
								sku: {
									type: 'string',
								},
							},
							required: [
								'sku',
							],
							type: 'object',
						},
						type: 'array',
					},
					seller: {
						properties: {
							id: {
								type: 'string',
							},
						},
						required: [
							'id',
						],
						type: 'object',
					},
				},
				required: [
					'id',
					'items',
					'seller',
				],
				type: 'object',
			},
			Problem: {
				properties: {
					code: {
						type: 'string',
					},
				},
				required: [
					'code',
				],
				type: 'object',
			},
		},
	},
	info: {
		title: 'Orders',
		version: '1.0.0',
	},
	openapi: '3.0.3',
	paths: {
		'/orders/{id}': {
			get: {
				operationId: 'get',
				parameters: [
					{
						in: 'path',
						name: 'id',
						required: true,
						schema: {
							type: 'string',
						},
					},
				],
				responses: {
					'200': {
						content: {
							'application/json': {
								schema: {
									$ref: '#/components/schemas/Order',
								},
							},
						},
						description: 'ok',
					},
					'404': {
						content: {
							'application/json': {
								schema: {
									$ref: '#/components/schemas/Problem',
								},
							},
						},
						description: 'missing',
					},
				},
				tags: [
					'order',
				],
			},
		},
	},
}

async function tsc(tscArguments: string[]) {
	try {
		await run(path.join(ROOT, 'node_modules/.bin/tsc'), tscArguments, {
			cwd: workDirectory,
		})
		return ''
	} catch (error) {
		const failure = error as {
			message: string
			stderr?: string
			stdout?: string
		}

		return failure.stdout || failure.stderr || failure.message
	}
}

beforeAll(async () => {
	await mkdir(SCRATCH, {
		recursive: true,
	})
	workDirectory = await mkdtemp(path.join(SCRATCH, 'e2e-'))

	server = createServer((request, response) => {
		let body = ''
		request.on('data', (chunk) => {
			body += chunk
		})
		request.on('end', () => {
			received.push({
				body,
				headers: request.headers,
				method: request.method!,
				url: request.url!,
			})
			const route = routes[`${request.method} ${request.url!.split('?')[0]}`]
			const [status, payload, type] = route
				? route(body)
				: [
						500,
						'no route',
						'text/plain',
					]
			response.writeHead(
				status,
				type
					? {
							'content-type': type,
						}
					: {},
			)
			response.end(payload)
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
	server.close()
	await rm(workDirectory, {
		force: true,
		recursive: true,
	})
})

describe('generate', () => {
	it('writes the SDK files next to the Kubb types', async () => {
		const result = await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'sdk',
				validate: true,
			},
			{
				workingDirectory: workDirectory,
			},
		)

		expect(result.files).toEqual([
			'client.ts',
			'index.ts',
			'schemas.ts',
			'sdk.ts',
			'types.ts',
		])
		expect(result.operations).toBe(10)
		expect(result.output).toBe(path.join(workDirectory, 'sdk'))
	})

	it('builds the dot tree from tag and operationId', async () => {
		const sdk = await readFile(path.join(workDirectory, 'sdk/sdk.ts'), 'utf8')

		for (const member of [
			"health: op<'health'>",
			"create: op<'coupon.create'>",
			"getCouponsById: op<'coupon.getCouponsById'>",
			"profile: op<'admin.profile'>",
			"profile: op<'backoffice.profile'>",
			"redeemCode: op<'couponCodes.redeemCode'>",
			"postSessions: op<'auth.postSessions'>",
		]) {
			expect(sdk.replaceAll('"', "'")).toContain(member)
		}

		const schemas = await readFile(
			path.join(workDirectory, 'sdk/schemas.ts'),
			'utf8',
		)

		expect(schemas).toContain('z.instanceof(Blob)')
		expect(schemas).not.toContain('z.instanceof(File)')
		expect(schemas).toContain('.prefault({})')
		expect(schemas).not.toContain('.default({})')
		// `date-time` accepts an offset: the server writes `-03:00`, not only `Z`.
		expect(schemas).toContain('z.iso.datetime({ offset: true })')
		expect(schemas).not.toContain('z.iso.datetime()')
		// A table id is a pattern, not a format: it reaches the client as is.
		expect(schemas).toContain('/^usr_[0-9A-Za-z]{24}$/')
		expect(schemas).not.toContain('uuid')
		expect(sdk).toContain('@deprecated')
		expect(sdk).toContain('Never closes a *\\/ comment.')
	})

	it('compiles under the strictest consumer settings, bundler and nodenext', async () => {
		await writeFile(
			path.join(workDirectory, 'consumer.ts'),
			`import {
	type Acme,
	AcmeError,
	type AcmeErrorBody,
	type AcmeInput,
	type AcmeOutput,
	type Coupon,
	createAcme,
} from './sdk/index.js'

const acme = createAcme({ baseURL: '/api' })
const result = createAcme({ baseURL: '/api', returns: 'result' })

export async function check(file: Blob) {
	const coupon: Coupon = await acme.coupon.create({ body: { code: 'X' } })
	const list: Coupon[] = await acme.coupon.list({ headers: { 'x-tenant': 't' }, query: { page: 1 } })
	await acme.health()
	await acme.coupon.uploadImage({ body: { file }, path: { id: '1' } })

	// @ts-expect-error the body is required
	await acme.coupon.create()
	// @ts-expect-error code must be a string
	await acme.coupon.create({ body: { code: 1 } })
	// @ts-expect-error the path parameter is required
	await acme.coupon.getCouponsById({})
	// @ts-expect-error the namespace has no such method
	await acme.coupon.nope()

	const couponResult = await result.coupon.getCouponsById({ path: { id: '1' } })
	if (couponResult.ok) {
		const found: Coupon = couponResult.data
	} else if (couponResult.status === 404) {
		const problem: { code: string } = couponResult.error
	}
	// @ts-expect-error data only exists once ok is narrowed
	couponResult.data

	const health = await result.health()
	// @ts-expect-error health declares no error status: a failure throws instead
	health.error
	const session = await result.auth.postSessions({ body: { password: 'p', username: 'u' } })
	if (!session.ok) {
		const problem: { code: string } = session.error
		const status: number = session.status
	}

	const input: AcmeInput<'coupon.create'>['body'] = { code: 'X' }
	const output: AcmeOutput<'coupon.list'> = list
	const error: AcmeErrorBody<'coupon.create'> = { code: 'conflict' }
	const typed: Acme<'result'> = result
	const caught: unknown = new Error()
	if (caught instanceof AcmeError) {
		const status: number = caught.status
	}
	return [coupon, input, output, error, typed]
}
`,
		)

		const strict = [
			'--ignoreConfig',
			'--noEmit',
			'--strict',
			'--exactOptionalPropertyTypes',
			'--noUncheckedIndexedAccess',
			'--verbatimModuleSyntax',
			'--erasableSyntaxOnly',
			'--skipLibCheck',
			'--target',
			'es2022',
			'--types',
			'node',
			'--typeRoots',
			path.join(ROOT, 'node_modules/@types'),
		]

		expect(
			await tsc([
				...strict,
				'--module',
				'esnext',
				'--moduleResolution',
				'bundler',
				'--lib',
				'es2022,dom',
				'consumer.ts',
			]),
		).toBe('')
		// Negative control: the same command must fail on a wrong call, or the
		// two passes above prove nothing.
		await writeFile(
			path.join(workDirectory, 'broken.ts'),
			`import { createAcme } from './sdk/index.js'\nawait createAcme({ baseURL: '' }).coupon.create({ body: { code: 1 } })\n`,
		)
		expect(
			await tsc([
				...strict,
				'--module',
				'esnext',
				'--moduleResolution',
				'bundler',
				'--lib',
				'es2022,dom',
				'broken.ts',
			]),
		).toContain("Type 'number' is not assignable to type 'string'")
		// A backend: Node module resolution and no DOM lib.
		expect(
			await tsc([
				...strict,
				'--module',
				'nodenext',
				'--moduleResolution',
				'nodenext',
				'--lib',
				'es2022',
				'consumer.ts',
			]),
		).toBe('')
	})

	it('calls the API with the data return mode', async () => {
		const { AcmeError, createAcme } = await import(
			path.join(workDirectory, 'sdk/index.ts')
		)
		const acme = createAcme({
			baseURL,
			headers: () => ({
				authorization: 'Bearer t',
			}),
		})
		received = []

		expect(await acme.health()).toEqual({
			ok: true,
		})
		expect(await acme.admin.profile()).toEqual({
			name: 'Ada',
		})
		expect(await acme.backoffice.profile()).toEqual({
			name: 'Grace',
		})
		expect(
			await acme.coupon.create({
				body: {
					code: 'X10',
				},
			}),
		).toEqual({
			code: 'X10',
			id: 'c2',
		})
		expect(
			await acme.coupon.list({
				headers: {
					'x-tenant': 'acme',
				},
				query: {
					codes: [
						'a',
						'b',
					],
					filter: {
						code: 'X',
						min: 2,
					},
					ids: [
						'1',
						'2',
					],
					page: 2,
				},
			}),
		).toEqual([
			{
				code: 'X10',
				id: 'c1',
			},
		])
		expect(
			await acme.coupon.delete({
				path: {
					id: 'c1',
				},
			}),
		).toBeUndefined()
		expect(
			await acme.auth.postSessions({
				body: {
					password: 'p',
					username: 'u',
				},
			}),
		).toBe('token-123')
		expect(
			await acme.coupon.uploadImage({
				body: {
					alt: 'cover',
					file: new Blob(
						[
							'png-bytes',
						],
						{
							type: 'image/png',
						},
					),
				},
				path: {
					id: 'c1',
				},
			}),
		).toBeUndefined()

		const error = await acme.coupon
			.getCouponsById({
				path: {
					id: 'missing',
				},
			})
			.catch((rejection: unknown) => rejection)
		expect(error).toBeInstanceOf(AcmeError)
		expect(error).toMatchObject({
			body: {
				code: 'not_found',
			},
			status: 404,
		})

		const [, , , create, list, , session, upload] = received
		expect(received[0]!.headers.authorization).toBe('Bearer t')
		expect(create!.headers['content-type']).toBe('application/json')
		expect(JSON.parse(create!.body)).toEqual({
			code: 'X10',
		})
		expect(decodeURIComponent(list!.url)).toBe(
			'/api/v1/coupons?codes=a,b&filter[code]=X&filter[min]=2&ids=1&ids=2&page=2',
		)
		expect(list!.headers['x-tenant']).toBe('acme')
		expect(session!.headers['content-type']).toContain(
			'application/x-www-form-urlencoded',
		)
		expect(session!.body).toBe('password=p&username=u')
		expect(upload!.headers['content-type']).toContain('multipart/form-data')
		expect(upload!.body).toContain('png-bytes')
		expect(upload!.body).toContain('cover')
	})

	it('resolves a discriminated result instead of throwing with returns: result', async () => {
		const { createAcme } = await import(
			path.join(workDirectory, 'sdk/index.ts')
		)
		const acme = createAcme({
			baseURL,
			returns: 'result',
		})

		expect(
			await acme.coupon.getCouponsById({
				path: {
					id: 'missing',
				},
			}),
		).toMatchObject({
			error: {
				code: 'not_found',
			},
			ok: false,
			status: 404,
		})
		expect(await acme.health()).toMatchObject({
			data: {
				ok: true,
			},
			ok: true,
			status: 200,
		})
	})

	it('validates responses and requests with the generated zod schemas', async () => {
		const { createAcme } = await import(
			path.join(workDirectory, 'sdk/index.ts')
		)
		const acme = createAcme({
			baseURL,
		})
		received = []

		await expect(
			acme.coupon.getCouponsById({
				path: {
					id: 'wrong',
				},
			}),
		).rejects.toThrow()
		await expect(
			acme.coupon.create({
				body: {
					code: 1,
				},
			}),
		).rejects.toThrow()
		// The invalid body never left the process.
		expect(received.map((request) => request.method)).toEqual([
			'GET',
		])

		// Validation accepts the omitted object (the prefault); the body goes out
		// as given and the server applies its own defaults.
		await acme.couponCodes.redeemCode({
			body: {
				code: 'X',
			},
		})
		expect(JSON.parse(received.at(-1)!.body)).toEqual({
			code: 'X',
		})
	})

	it('writes the same SDK as before for the boolean and string modes', async () => {
		const outputs: Record<string, Record<string, string>> = {}

		for (const [output, validate] of [
			[
				'mode-response',
				'response',
			],
			[
				'mode-response-object',
				{
					response: true,
				},
			],
			[
				'mode-both',
				true,
			],
			[
				'mode-both-object',
				{
					request: true,
					response: true,
				},
			],
		] as const) {
			await generate(
				{
					input: FIXTURE,
					name: 'acme',
					output,
					validate,
				},
				{
					workingDirectory: workDirectory,
				},
			)
			outputs[output] = Object.fromEntries(
				await Promise.all(
					[
						'index.ts',
						'schemas.ts',
						'sdk.ts',
					].map(
						async (file) =>
							[
								file,
								await readFile(path.join(workDirectory, output, file), 'utf8'),
							] as const,
					),
				),
			)
		}

		expect(outputs['mode-response-object']).toEqual(outputs['mode-response'])
		expect(outputs['mode-both-object']).toEqual(outputs['mode-both'])
		// The generated sdk.ts and index.ts of 'response' as they were before
		// `errors` and `strict` existed.
		expect(outputs['mode-response']!['sdk.ts']).toMatchSnapshot()
		expect(outputs['mode-response']!['index.ts']).toMatchSnapshot()
		expect(outputs['mode-both']!['sdk.ts']).not.toContain('strict')
		expect(outputs['mode-both']!['sdk.ts']).not.toContain('errors: {')
	})

	it('checks error bodies and undeclared keys with validate errors + strict', async () => {
		const result = await generate(
			{
				input: ORDERS,
				name: 'shop',
				output: 'strict',
				validate: {
					errors: true,
					strict: true,
				},
			},
			{
				workingDirectory: workDirectory,
			},
		)
		const sdk = await readFile(path.join(result.output, 'sdk.ts'), 'utf8')

		expect(sdk).toContain('errors: { "404": schemas.')
		expect(sdk).toContain('strict: true')

		await writeFile(
			path.join(workDirectory, 'strict-consumer.ts'),
			`import { createShop, ShopValidationError } from './strict/index.js'

export async function check() {
	const shop = createShop({ baseURL: '/api', returns: 'result' })
	const order = await shop.order.get({ path: { id: '1' } })
	const caught: unknown = new Error()
	if (caught instanceof ShopValidationError) {
		const issues: string[] = caught.issues
		return issues
	}
	return order
}
`,
		)
		expect(
			await tsc([
				'--ignoreConfig',
				'--noEmit',
				'--strict',
				'--exactOptionalPropertyTypes',
				'--noUncheckedIndexedAccess',
				'--verbatimModuleSyntax',
				'--skipLibCheck',
				'--target',
				'es2022',
				'--module',
				'nodenext',
				'--moduleResolution',
				'nodenext',
				'--lib',
				'es2022',
				'--types',
				'node',
				'--typeRoots',
				path.join(ROOT, 'node_modules/@types'),
				'strict-consumer.ts',
			]),
		).toBe('')

		const { createShop, ShopValidationError } = await import(
			path.join(result.output, 'index.ts')
		)
		const shop = createShop({
			baseURL,
			returns: 'result',
		})

		expect(
			await shop.order.get({
				path: {
					id: 'ok',
				},
			}),
		).toMatchObject({
			data: {
				id: 'o1',
			},
			ok: true,
		})
		expect(
			await shop.order.get({
				path: {
					id: 'gone',
				},
			}),
		).toMatchObject({
			error: {
				code: 'not_found',
			},
			ok: false,
			status: 404,
		})

		const leak = await shop.order
			.get({
				path: {
					id: 'leak',
				},
			})
			.catch((error: unknown) => error)

		expect(leak).toBeInstanceOf(ShopValidationError)
		expect(leak.issues).toEqual([
			'items[0].token: not declared by the document',
			'seller.secret: not declared by the document',
		])

		const broken = await shop.order
			.get({
				path: {
					id: 'broken-404',
				},
			})
			.catch((error: unknown) => error)

		expect(broken).toBeInstanceOf(ShopValidationError)
		expect(broken.status).toBe(404)
		expect(broken.message).toContain('GET /orders/{id} answered 404')
	})

	it('regenerates over its own output and refuses a directory it did not write', async () => {
		await writeFile(path.join(workDirectory, 'sdk/stale.ts'), '')
		await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'sdk',
			},
			{
				workingDirectory: workDirectory,
			},
		)
		const files = (await import('node:fs/promises')).readdir(
			path.join(workDirectory, 'sdk'),
		)
		expect(await files).not.toContain('stale.ts')
		expect(await files).not.toContain('schemas.ts')
		expect(await files).toContain(MARKER)

		await mkdir(path.join(workDirectory, 'src'), {
			recursive: true,
		})
		await writeFile(path.join(workDirectory, 'src/main.ts'), 'keep me')
		await expect(
			generate(
				{
					input: FIXTURE,
					name: 'acme',
					output: 'src',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('has files openapi-sdk did not write')
		expect(
			await readFile(path.join(workDirectory, 'src/main.ts'), 'utf8'),
		).toBe('keep me')

		await expect(
			generate(
				{
					input: FIXTURE,
					name: 'acme',
					output: '.',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('is the project directory')
	})

	it('leaves the previous SDK untouched when a run fails', async () => {
		await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'kept',
			},
			{
				workingDirectory: workDirectory,
			},
		)
		const before = await readFile(
			path.join(workDirectory, 'kept/sdk.ts'),
			'utf8',
		)
		const spec = JSON.parse(await readFile(FIXTURE, 'utf8'))
		spec.components.schemas.AcmeError = {
			type: 'object',
		}

		await expect(
			generate(
				{
					input: spec,
					name: 'acme',
					output: 'kept',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('schema named AcmeError')
		expect(
			await readFile(path.join(workDirectory, 'kept/sdk.ts'), 'utf8'),
		).toBe(before)
		// No staging directory is left behind, and the next run still works.
		expect(
			(await readdir(workDirectory)).filter((entry) =>
				entry.includes('openapi-sdk-'),
			),
		).toEqual([])
		await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'kept',
			},
			{
				workingDirectory: workDirectory,
			},
		)
	})

	it('replaces a symlinked output where it points, keeping the link', async () => {
		await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'real-dir',
			},
			{
				workingDirectory: workDirectory,
			},
		)
		await writeFile(path.join(workDirectory, 'real-dir/sdk.ts'), '// old')
		await symlink(
			path.join(workDirectory, 'real-dir'),
			path.join(workDirectory, 'linked'),
		)

		await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'linked',
			},
			{
				workingDirectory: workDirectory,
			},
		)

		expect(
			(await lstat(path.join(workDirectory, 'linked'))).isSymbolicLink(),
		).toBe(true)
		expect(
			await readFile(path.join(workDirectory, 'real-dir/sdk.ts'), 'utf8'),
		).not.toBe('// old')
	})

	it('refuses to replace another SDK in the same directory', async () => {
		await expect(
			generate(
				{
					input: FIXTURE,
					name: 'billing',
					output: 'kept',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('holds the SDK "acme"; give "billing" its own directory')
		expect(
			await readFile(path.join(workDirectory, 'kept', MARKER), 'utf8'),
		).toContain('"acme"')
	})

	it('fails loudly when a schema collides with the names the SDK exports', async () => {
		const spec = JSON.parse(await readFile(FIXTURE, 'utf8'))
		spec.components.schemas.AcmeError = {
			type: 'object',
		}

		await expect(
			generate(
				{
					input: spec,
					name: 'acme',
					output: 'collision',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('schema named AcmeError')
	})

	it("refuses a schema that takes the name of an operation's type", async () => {
		const spec = JSON.parse(await readFile(FIXTURE, 'utf8'))
		spec.components.schemas.CouponCreateBody = {
			type: 'string',
		}

		await expect(
			generate(
				{
					input: spec,
					name: 'acme',
					output: 'shadowed',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('schema named CouponCreateBody')
	})

	it("accepts a schema named as the operation's type when it is that type", async () => {
		const spec = JSON.parse(await readFile(FIXTURE, 'utf8'))
		const { schemas } = spec.components

		schemas.CouponCreateBody = schemas.CreateCoupon
		spec.paths['/api/v1/coupons'].post.requestBody.content[
			'application/json'
		].schema.$ref = '#/components/schemas/CouponCreateBody'

		const { files } = await generate(
			{
				input: spec,
				name: 'acme',
				output: 'same-type',
			},
			{
				workingDirectory: workDirectory,
			},
		)

		expect(files).toContain('sdk.ts')
	})

	it('says which reference of the document points at nothing, and writes nothing', async () => {
		const spec = JSON.parse(await readFile(FIXTURE, 'utf8'))
		spec.components.schemas.Coupon = {
			$ref: '#/components/schemas/Nope',
		}

		await expect(
			generate(
				{
					input: spec,
					name: 'acme',
					output: 'dangling',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow(
			/^Kubb could not generate the types:\n {2}- .*#\/components\/schemas\/Nope/,
		)
		expect(await readdir(workDirectory)).not.toContain('dangling')
	})

	it('writes into an empty directory that already exists', async () => {
		await mkdir(path.join(workDirectory, 'ready'))

		const { files } = await generate(
			{
				input: FIXTURE,
				name: 'acme',
				output: 'ready',
			},
			{
				workingDirectory: workDirectory,
			},
		)

		expect(files).toContain('sdk.ts')
	})

	it('refuses a directory whose marker it cannot read, and keeps it', async () => {
		await mkdir(path.join(workDirectory, 'unreadable'))
		await writeFile(path.join(workDirectory, 'unreadable', MARKER), 'not json')

		await expect(
			generate(
				{
					input: FIXTURE,
					name: 'acme',
					output: 'unreadable',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('give "acme" its own directory')
		expect(await readdir(path.join(workDirectory, 'unreadable'))).toEqual([
			MARKER,
		])
	})

	it('sends the configured headers when the document is a URL', async () => {
		routes['GET /openapi.json'] = () => [
			200,
			'{"openapi":"3.0.3","info":{},"paths":{}}',
			'application/json',
		]
		received = []

		const { output } = await generate(
			{
				headers: {
					authorization: 'Bearer docs',
				},
				input: `${baseURL}/openapi.json`,
				name: 'remote',
				output: 'remote',
			},
			{
				workingDirectory: workDirectory,
			},
		)

		expect(received[0]?.headers.authorization).toBe('Bearer docs')
		// A document with no title or version names no source.
		expect(await readFile(path.join(output, 'sdk.ts'), 'utf8')).toContain(
			'// Generated by @turystack/openapi-sdk. Do not edit.',
		)
	})

	it('rejects a name that cannot become a factory', async () => {
		await expect(
			generate(
				{
					input: FIXTURE,
					name: '1st',
					output: 'x',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('cannot name a factory')
		await expect(
			generate(
				{
					input: FIXTURE,
					name: 'acme',
					output: '',
				},
				{
					workingDirectory: workDirectory,
				},
			),
		).rejects.toThrow('output is required')
	})

	it('writes a usable SDK for a document without operations', async () => {
		const result = await generate(
			{
				input: {
					info: {
						title: 'Empty',
						version: '1',
					},
					openapi: '3.0.3',
					paths: {},
				},
				name: 'empty',
				output: 'empty',
			},
			{
				workingDirectory: workDirectory,
			},
		)
		const { createEmpty } = await import(path.join(result.output, 'index.ts'))

		expect(result.operations).toBe(0)
		expect(
			createEmpty({
				baseURL,
			}),
		).toEqual({})
	})
})

describe('importExtension', () => {
	it('writes the same SDK with imports a bundler without .js aliases resolves', async () => {
		const read = async (importExtension?: 'js' | 'none') => {
			const output = path.join(workDirectory, `imports-${importExtension}`)
			const { files } = await generate({
				input: FIXTURE,
				name: 'acme',
				output,
				validate: true,
				...(importExtension
					? {
							importExtension,
						}
					: {}),
			})

			return Promise.all(
				files.map((file) => readFile(path.join(output, file), 'utf8')),
			)
		}
		const byDefault = await read()
		const without = await read('none')

		expect(await read('js')).toEqual(byDefault)
		expect(byDefault.join('\n')).toContain("from './client.js'")
		expect(without.join('\n')).not.toMatch(/from ['"]\.\/[^'"]+\.js['"]/)
		expect(without).toEqual(byDefault.map(dropImportExtensions))
	})

	it('leaves the values of the document alone', () => {
		const example = `  file: z.string().meta({ examples: ["from './a.js'"] }),`

		expect(dropImportExtensions(example)).toBe(example)
	})
})

describe('patchSchemas', () => {
	it('rewrites the two plugin-zod bugs and leaves document values alone', () => {
		const source = [
			'  file: z.instanceof(File),',
			"  opts: z.object({ a: z.string().default('x') }).optional().default({}),",
			'  pattern: z.string().regex(/z.instanceof(File)/),',
			"  label: z.string().default('x.default({})'),",
			'  inner: innerSchema.default({}),',
		].join('\n')

		expect(patchSchemas(source)).toBe(
			[
				'  file: z.instanceof(Blob),',
				"  opts: z.object({ a: z.string().default('x') }).optional().prefault({}),",
				'  pattern: z.string().regex(/z.instanceof(File)/),',
				"  label: z.string().default('x.default({})'),",
				'  inner: innerSchema.prefault({}),',
			].join('\n'),
		)
	})
})
