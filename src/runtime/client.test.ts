import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import {
	buildQuery,
	type ClientConfig,
	createCaller,
	type Operation,
	type Returns,
	SdkError,
	SdkValidationError,
} from '@/runtime/client.js'

type Sent = {
	init: RequestInit
	url: string
}

function fakeFetch(response: () => Response) {
	const sent: Sent[] = []
	const fetch = vi.fn(
		async (url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
			sent.push({
				init: init ?? {},
				url: String(url),
			})
			return response()
		},
	) as unknown as typeof globalThis.fetch

	return {
		fetch,
		sent,
	}
}

function json(status: number, body: unknown) {
	return () =>
		new Response(JSON.stringify(body), {
			headers: {
				'content-type': 'application/json',
			},
			status,
		})
}

function caller<R extends Returns = 'data'>(
	response: () => Response,
	config: Partial<ClientConfig<R>> = {},
) {
	const { fetch, sent } = fakeFetch(response)
	const call = createCaller({
		baseURL: 'https://api.test/',
		fetch,
		...config,
	})

	return {
		call,
		sent,
	}
}

const get: Operation = {
	method: 'GET',
	path: '/items/{id}',
}
const post: Operation = {
	body: 'json',
	method: 'POST',
	path: '/items',
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('buildQuery', () => {
	it('serializes form + explode by default and skips empty values', () => {
		expect(
			decodeURIComponent(
				buildQuery({
					a: [
						'1',
						null,
						'2',
					],
					b: true,
					c: undefined,
					d: null,
					e: new Date('2026-01-02T03:04:05.000Z'),
				}),
			),
		).toBe('?a=1&a=2&b=true&e=2026-01-02T03:04:05.000Z')
	})

	it('joins arrays when explode is off or the style is delimited', () => {
		expect(
			decodeURIComponent(
				buildQuery(
					{
						form: [
							'a',
							'b',
						],
						pipe: [
							'a',
							'b',
						],
						space: [
							'a',
							'b',
						],
					},
					{
						form: {
							explode: false,
							style: 'form',
						},
						pipe: {
							explode: false,
							style: 'pipeDelimited',
						},
						space: {
							explode: false,
							style: 'spaceDelimited',
						},
					},
				).replaceAll('+', ' '),
			),
		).toBe('?form=a,b&pipe=a|b&space=a b')
	})

	it('spreads objects per style', () => {
		const filter = {
			code: 'X',
			empty: null,
			min: 2,
		}

		expect(
			decodeURIComponent(
				buildQuery(
					{
						filter,
					},
					{
						filter: {
							explode: true,
							style: 'deepObject',
						},
					},
				),
			),
		).toBe('?filter[code]=X&filter[min]=2')
		expect(
			buildQuery({
				filter,
			}),
		).toBe('?code=X&min=2')
		expect(
			decodeURIComponent(
				buildQuery(
					{
						filter,
					},
					{
						filter: {
							explode: false,
							style: 'form',
						},
					},
				),
			),
		).toBe('?filter=code,X,min,2')
	})

	it('drops arrays under deepObject and returns nothing for no query', () => {
		expect(
			buildQuery(
				{
					a: [
						'1',
					],
				},
				{
					a: {
						style: 'deepObject',
					},
				},
			),
		).toBe('')
		expect(buildQuery(undefined)).toBe('')
		expect(buildQuery({})).toBe('')
	})
})

describe('createCaller', () => {
	it('builds the URL from baseURL, encoded path parameters and the query', async () => {
		const { call, sent } = caller(json(200, {}))

		await call(get, {
			path: {
				id: 'a b/c',
			},
			query: {
				page: 2,
			},
		})

		expect(sent[0]!.url).toBe('https://api.test/items/a%20b%2Fc?page=2')
		expect(sent[0]!.init.method).toBe('GET')
	})

	it('throws before sending when a path parameter is missing', async () => {
		const { call, sent } = caller(json(200, {}))

		await expect(call(get, {})).rejects.toThrow(
			'Missing path parameter "id" for GET /items/{id}',
		)
		await expect(call(get)).rejects.toThrow('Missing path parameter')
		expect(sent).toHaveLength(0)
	})

	it('layers headers: config, then operation input, then the call', async () => {
		const { call, sent } = caller(json(200, {}), {
			headers: async () => [
				[
					'x-a',
					'config',
				],
				[
					'x-b',
					'config',
				],
			],
		})

		await call(
			get,
			{
				headers: {
					'x-b': 'input',
					'x-c': 1,
					'x-skip': undefined,
				},
				path: {
					id: 1,
				},
			},
			{
				headers: new Headers({
					'x-c': 'call',
				}),
			},
		)

		const headers = sent[0]!.init.headers as Headers
		expect(Object.fromEntries(headers)).toEqual({
			'x-a': 'config',
			'x-b': 'input',
			'x-c': 'call',
		})
	})

	it('accepts static config headers and lets the call override credentials', async () => {
		const { call, sent } = caller(json(200, {}), {
			credentials: 'include',
			headers: {
				'x-a': '1',
			},
		})

		await call(get, {
			path: {
				id: 1,
			},
		})
		await call(
			get,
			{
				path: {
					id: 1,
				},
			},
			{
				credentials: 'omit',
				signal: AbortSignal.timeout(1000),
			},
		)

		expect((sent[0]!.init.headers as Headers).get('x-a')).toBe('1')
		expect(sent[0]!.init.credentials).toBe('include')
		expect(sent[1]!.init.credentials).toBe('omit')
		expect(sent[1]!.init.signal).toBeInstanceOf(AbortSignal)
	})

	it('encodes a JSON body and keeps a content-type the caller set', async () => {
		const { call, sent } = caller(json(201, {}))

		await call(post, {
			body: {
				a: 1,
			},
		})
		await call(post, {
			body: {
				a: 1,
			},
			headers: {
				'content-type': 'application/vnd.api+json',
			},
		})
		await call(post, {})

		expect(sent[0]!.init.body).toBe('{"a":1}')
		expect((sent[0]!.init.headers as Headers).get('content-type')).toBe(
			'application/json',
		)
		expect((sent[1]!.init.headers as Headers).get('content-type')).toBe(
			'application/vnd.api+json',
		)
		expect('body' in sent[2]!.init).toBe(false)
	})

	it('builds FormData and URLSearchParams bodies from objects', async () => {
		const { call, sent } = caller(json(200, {}))
		const file = new Blob([
			'bytes',
		])

		await call(
			{
				body: 'form-data',
				method: 'POST',
				path: '/upload',
			},
			{
				body: {
					file,
					meta: {
						a: 1,
					},
					none: null,
					tags: [
						'x',
						'y',
					],
					when: new Date(0),
				},
			},
		)
		await call(
			{
				body: 'urlencoded',
				method: 'POST',
				path: '/login',
			},
			{
				body: {
					a: [
						'1',
						null,
					],
					b: 2,
					c: undefined,
				},
			},
		)
		await call(
			{
				body: 'form-data',
				method: 'POST',
				path: '/upload',
			},
			{
				body: 'not-an-object-but-passes-through',
			},
		)

		const form = sent[0]!.init.body as FormData
		expect(form.get('file')).toBeInstanceOf(Blob)
		expect(form.get('meta')).toBe('{"a":1}')
		expect(form.getAll('tags')).toEqual([
			'x',
			'y',
		])
		expect(form.has('none')).toBe(false)
		expect(form.get('when')).toBe('1970-01-01T00:00:00.000Z')
		expect(String(sent[1]!.init.body)).toBe('a=1&b=2')
		expect(sent[2]!.init.body).toBe('not-an-object-but-passes-through')
	})

	it('passes ready-made bodies through untouched', async () => {
		const { call, sent } = caller(json(200, {}))
		const bodies = [
			new FormData(),
			new URLSearchParams('a=1'),
			new Uint8Array([
				1,
			]),
			new ArrayBuffer(1),
			new Blob([
				'x',
			]),
		]

		for (const body of bodies) {
			await call(
				{
					body: 'raw',
					method: 'PUT',
					path: '/raw',
				},
				{
					body,
				},
			)
		}

		expect(sent.map((request) => request.init.body)).toEqual(bodies)
	})

	it('treats an object body of a form operation without a record as empty', async () => {
		const { call, sent } = caller(json(200, {}))

		await call(
			{
				body: 'form-data',
				method: 'POST',
				path: '/f',
			},
			{
				body: 42,
			},
		)
		await call(
			{
				body: 'urlencoded',
				method: 'POST',
				path: '/u',
			},
			{
				body: [
					1,
				],
			},
		)

		expect([
			...(sent[0]!.init.body as FormData).keys(),
		]).toEqual([])
		expect(String(sent[1]!.init.body)).toBe('')
	})

	it('reads JSON, text, empty and binary responses', async () => {
		const responses = [
			new Response(null, {
				status: 204,
			}),
			new Response('', {
				headers: {
					'content-type': 'application/json',
				},
				status: 200,
			}),
			new Response('plain', {
				headers: {
					'content-type': 'text/plain',
				},
				status: 200,
			}),
			new Response('untyped', {
				status: 200,
			}),
			new Response(
				new Uint8Array([
					1,
					2,
				]),
				{
					headers: {
						'content-type': 'application/octet-stream',
					},
					status: 200,
				},
			),
			new Response('{"a":1}', {
				headers: {
					'content-type': 'application/problem+json',
				},
				status: 200,
			}),
		]
		const { call } = caller(() => responses.shift()!)
		const read = () =>
			call({
				method: 'GET',
				path: '/r',
			})

		expect(await read()).toBeUndefined()
		expect(await read()).toBeUndefined()
		expect(await read()).toBe('plain')
		expect(await read()).toBe('untyped')
		expect(await read()).toBeInstanceOf(Blob)
		expect(await read()).toEqual({
			a: 1,
		})
	})

	it('throws SdkError with status and body for a failed call in data mode', async () => {
		const { call } = caller(
			json(409, {
				code: 'conflict',
			}),
		)
		const error = await call(post, {
			body: {},
		}).catch((rejection: unknown) => rejection)

		expect(error).toBeInstanceOf(SdkError)
		expect(error).toMatchObject({
			body: {
				code: 'conflict',
			},
			message: 'POST /items failed with status 409',
			name: 'SdkError',
			status: 409,
		})
		expect((error as SdkError).response.status).toBe(409)
	})

	it('resolves both outcomes in result mode', async () => {
		const outcomes = [
			json(200, {
				a: 1,
			}),
			json(404, {
				code: 'nf',
			}),
		]
		const { call } = caller(() => outcomes.shift()!(), {
			returns: 'result',
		})
		const get = {
			errors: [
				'404',
			],
			method: 'GET',
			path: '/items/{id}',
		}

		expect(
			await call(get, {
				path: {
					id: 1,
				},
			}),
		).toMatchObject({
			data: {
				a: 1,
			},
			ok: true,
			status: 200,
		})
		expect(
			await call(get, {
				path: {
					id: 1,
				},
			}),
		).toMatchObject({
			error: {
				code: 'nf',
			},
			ok: false,
			status: 404,
		})
	})

	it('runs the body validator before sending and the status validator after', async () => {
		const { call, sent } = caller(
			json(200, {
				a: 1,
			}),
		)
		const rejecting = {
			parse: () => {
				throw new Error('invalid')
			},
		}
		const tagging = {
			parse: (value: unknown) => ({
				checked: value,
			}),
		}

		await expect(
			call(
				{
					...post,
					validate: {
						body: rejecting,
					},
				},
				{
					body: {},
				},
			),
		).rejects.toThrow('invalid')
		expect(sent).toHaveLength(0)

		expect(
			await call({
				...post,
				validate: {
					body: rejecting,
				},
			}),
		).toEqual({
			a: 1,
		})
		expect(
			await call(
				{
					...get,
					validate: {
						responses: {
							200: tagging,
						},
					},
				},
				{
					path: {
						id: 1,
					},
				},
			),
		).toEqual({
			checked: {
				a: 1,
			},
		})
		expect(
			await call(
				{
					...get,
					validate: {
						responses: {
							default: tagging,
						},
					},
				},
				{
					path: {
						id: 1,
					},
				},
			),
		).toEqual({
			checked: {
				a: 1,
			},
		})
	})

	it('falls back to the global fetch', async () => {
		const { fetch, sent } = fakeFetch(
			json(200, {
				a: 1,
			}),
		)
		vi.stubGlobal('fetch', fetch)

		const call = createCaller({
			baseURL: 'https://api.test',
		})

		expect(
			await call(get, {
				path: {
					id: 1,
				},
			}),
		).toEqual({
			a: 1,
		})
		expect(sent[0]!.url).toBe('https://api.test/items/1')
	})

	it('throws for a status the document does not declare, even in result mode', async () => {
		const outcomes = [
			json(500, {
				code: 'boom',
			}),
			json(500, {
				code: 'boom',
			}),
		]
		const { call } = caller(() => outcomes.shift()!(), {
			returns: 'result',
		})

		const undeclared = await call({
			errors: [
				'404',
			],
			method: 'GET',
			path: '/x',
		}).catch((error: unknown) => error)
		expect(undeclared).toBeInstanceOf(SdkError)
		expect(undeclared).toMatchObject({
			status: 500,
		})
		// `default` declares every status.
		expect(
			await call({
				errors: [
					'default',
				],
				method: 'GET',
				path: '/x',
			}),
		).toMatchObject({
			error: {
				code: 'boom',
			},
			ok: false,
			status: 500,
		})
	})

	it('treats a declared status range like 4XX as declared', async () => {
		const { call } = caller(
			json(404, {
				code: 'nf',
			}),
			{
				returns: 'result',
			},
		)

		expect(
			await call({
				errors: [
					'4XX',
				],
				method: 'GET',
				path: '/x',
			}),
		).toMatchObject({
			ok: false,
			status: 404,
		})
		await expect(
			call({
				errors: [
					'5XX',
				],
				method: 'GET',
				path: '/x',
			}),
		).rejects.toBeInstanceOf(SdkError)
	})

	it('validates success bodies only, so an error keeps its status', async () => {
		const outcomes = [
			json(500, {
				unexpected: true,
			}),
			json(500, {
				unexpected: true,
			}),
		]
		const rejecting = {
			parse: () => {
				throw new Error('invalid')
			},
		}
		const operation: Operation = {
			errors: [
				'default',
			],
			method: 'GET',
			path: '/x',
			validate: {
				responses: {
					default: rejecting,
				},
			},
		}

		const data = caller(() => outcomes.shift()!())
		const error = await data
			.call(operation)
			.catch((rejection: unknown) => rejection)
		expect(error).toBeInstanceOf(SdkError)

		const result = caller(() => outcomes.shift()!(), {
			returns: 'result',
		})
		expect(await result.call(operation)).toMatchObject({
			ok: false,
			status: 500,
		})
	})

	it('falls back to text for an error body that is not the JSON it claims', async () => {
		const html = () =>
			new Response('<html>Bad gateway</html>', {
				headers: {
					'content-type': 'application/json',
				},
				status: 502,
			})
		const { call } = caller(html, {
			returns: 'result',
		})

		expect(
			await call({
				errors: [
					'default',
				],
				method: 'GET',
				path: '/x',
			}),
		).toMatchObject({
			error: '<html>Bad gateway</html>',
			ok: false,
			status: 502,
		})

		const broken = caller(
			() =>
				new Response('{not json', {
					headers: {
						'content-type': 'application/json',
					},
					status: 200,
				}),
		)
		await expect(
			broken.call({
				method: 'GET',
				path: '/x',
			}),
		).rejects.toThrow(SyntaxError)
	})

	it('encodes a string as JSON where the document says JSON', async () => {
		const { call, sent } = caller(json(200, {}))

		await call(post, {
			body: 'hello',
		})
		await call(
			{
				body: 'raw',
				method: 'POST',
				path: '/raw',
			},
			{
				body: 'hello',
			},
		)

		expect(sent[0]!.init.body).toBe('"hello"')
		expect((sent[0]!.init.headers as Headers).get('content-type')).toBe(
			'application/json',
		)
		expect(sent[1]!.init.body).toBe('hello')
	})

	it('JSON-encodes objects where a scalar is expected', () => {
		expect(
			decodeURIComponent(
				buildQuery({
					f: [
						{
							a: 1,
						},
					],
				}),
			),
		).toBe('?f={"a":1}')
	})
})

describe('validate.strict', () => {
	const seller = z.object({
		id: z.string(),
		name: z.string(),
	})
	const order = z.object({
		id: z.string(),
		items: z.array(
			z.object({
				sku: z.string(),
			}),
		),
		note: z.string().default('none'),
		seller,
	})
	const read: Operation = {
		method: 'GET',
		path: '/orders',
	}
	const strictGet: Operation = {
		...read,
		validate: {
			responses: {
				200: order,
			},
			strict: true,
		},
	}
	const valid = {
		id: 'o1',
		items: [
			{
				sku: 'a',
			},
			{
				sku: 'b',
			},
		],
		seller: {
			id: 's1',
			name: 'Ada',
		},
	}

	async function rejection(promise: Promise<unknown>) {
		return promise.then(
			() => {
				throw new Error('expected a rejection')
			},
			(error: unknown) => error,
		)
	}

	it('names every key the document does not declare, nested and in arrays', async () => {
		const { call } = caller(
			json(200, {
				...valid,
				internal: true,
				items: [
					{
						sku: 'a',
					},
					{
						sku: 'b',
						token: 't',
					},
				],
				seller: {
					...valid.seller,
					secret: 'x',
				},
			}),
		)

		const error = await rejection(call(strictGet))

		expect(error).toBeInstanceOf(SdkValidationError)
		expect((error as SdkValidationError).issues).toEqual([
			'items[1].token: not declared by the document',
			'seller.secret: not declared by the document',
			'internal: not declared by the document',
		])
		expect((error as SdkValidationError).status).toBe(200)
		expect((error as Error).message).toContain(
			'GET /orders answered 200 with a body the document does not allow',
		)
		expect((error as Error).message).toContain('  - seller.secret')
	})

	it('names an extra key inside a top-level array', async () => {
		const { call } = caller(
			json(200, [
				{
					sku: 'a',
				},
				{
					leaked: 1,
					sku: 'b',
				},
			]),
		)

		const error = await rejection(
			call({
				method: 'GET',
				path: '/items',
				validate: {
					responses: {
						default: z.array(
							z.object({
								sku: z.string(),
							}),
						),
					},
					strict: true,
				},
			}),
		)

		expect((error as SdkValidationError).issues).toEqual([
			'[1].leaked: not declared by the document',
		])
	})

	it('resolves the body exactly as sent when it matches', async () => {
		const { call } = caller(json(200, valid))

		// `note` has a default: the parsed copy would fill it, the body as sent does not.
		expect(await call(strictGet)).toEqual(valid)
	})

	/** The issues of a strict 200 checked by `schema`, or `[]` when it resolves. */
	async function issuesFor(
		schema: {
			parse: (value: unknown) => unknown
		},
		body: unknown,
	) {
		const { call } = caller(json(200, body))

		return call({
			...read,
			validate: {
				responses: {
					200: schema,
				},
				strict: true,
			},
		}).then(
			(resolved) => {
				expect(resolved).toEqual(body)

				return []
			},
			(error: unknown) => (error as SdkValidationError).issues,
		)
	}

	it('checks a success declared as a range, and prefers its own status', async () => {
		const { call } = caller(
			json(201, {
				id: 'o1',
				secret: 'x',
			}),
		)
		const id = z.object({
			id: z.string(),
		})

		await expect(
			call({
				...read,
				validate: {
					responses: {
						'2XX': id,
					},
					strict: true,
				},
			}),
		).rejects.toMatchObject({
			issues: [
				'secret: not declared by the document',
			],
		})
		await expect(
			call({
				...read,
				validate: {
					responses: {
						'2XX': id,
						'201': id.extend({
							secret: z.string(),
						}),
					},
					strict: true,
				},
			}),
		).resolves.toEqual({
			id: 'o1',
			secret: 'x',
		})
	})

	describe('with a union', () => {
		const card = z.object({
			id: z.string(),
		})
		const paidCard = z.object({
			buyer: z.object({
				name: z.string(),
			}),
			id: z.string(),
		})

		it('accepts a key only a later option declares, and nothing else', async () => {
			for (const wrap of [
				(schema: z.ZodType) => schema,
				(schema: z.ZodType) => schema.optional(),
				(schema: z.ZodType) => schema.nullable(),
				(schema: z.ZodType) => z.lazy(() => schema),
				(schema: z.ZodType) => schema.readonly(),
			]) {
				const schema = z.object({
					data: z.array(
						wrap(
							z.union([
								card,
								paidCard,
							]),
						),
					),
				})
				const paid = {
					buyer: {
						name: 'Ada',
					},
					id: 'c1',
				}

				expect(
					await issuesFor(schema, {
						data: [
							paid,
						],
					}),
				).toEqual([])
				expect(
					(
						await issuesFor(schema, {
							data: [
								paid,
								{
									...paid,
									buyer: {
										name: 'Ada',
										tax_id: '1',
									},
									secret: 'x',
								},
							],
						})
					).sort(),
				).toEqual([
					'data[1].buyer.tax_id: not declared by the document',
					'data[1].secret: not declared by the document',
				])
			}
		})

		it('does not lend the keys of an option the body does not match', async () => {
			expect(
				await issuesFor(
					z.union([
						card,
						paidCard,
					]),
					{
						buyer: 'not an object',
						id: 'c1',
					},
				),
			).toEqual([
				'buyer: not declared by the document',
			])
		})

		it('names a key no matching option declares inside a shared parent', async () => {
			const withName = z.object({
				buyer: z.object({
					name: z.string(),
				}),
			})
			const withPhone = z.object({
				buyer: z.object({
					phone: z.string(),
				}),
			})

			expect(
				await issuesFor(
					z.union([
						withName,
						withPhone,
					]),
					{
						buyer: {
							name: 'Ada',
							phone: '1',
							token: 't',
						},
					},
				),
			).toEqual([
				'buyer.token: not declared by the document',
			])
		})

		it('reads the option a discriminator names', async () => {
			const schema = z.discriminatedUnion('type', [
				z.object({
					last_digits: z.string(),
					type: z.literal('card'),
				}),
				z.object({
					type: z.literal('pix'),
				}),
			])

			expect(
				await issuesFor(schema, {
					last_digits: '4242',
					type: 'pix',
				}),
			).toEqual([
				'last_digits: not declared by the document',
			])
		})
	})

	it('joins what the sides of an intersection declare', async () => {
		const schema = z.intersection(
			z.object({
				id: z.string(),
			}),
			z.object({
				name: z.string(),
			}),
		)

		expect(
			await issuesFor(schema, {
				id: 'o1',
				name: 'Ada',
				secret: 'x',
			}),
		).toEqual([
			'secret: not declared by the document',
		])
	})

	it('looks inside records, tuples and catchalls, and nowhere inside unknown', async () => {
		const leaf = z.object({
			id: z.string(),
		})
		const schema = z
			.object({
				by_day: z.record(z.string(), leaf),
				free: z.unknown(),
				pair: z.tuple(
					[
						z.string(),
						leaf,
					],
					leaf,
				),
			})
			.catchall(leaf)
		const leaked = {
			id: '1',
			token: 't',
		}

		expect(
			await issuesFor(schema, {
				by_day: {
					monday: leaked,
				},
				free: leaked,
				other: leaked,
				pair: [
					'a',
					leaked,
					leaked,
				],
			}),
		).toEqual([
			'by_day.monday.token: not declared by the document',
			'other.token: not declared by the document',
			'pair[1].token: not declared by the document',
			'pair[2].token: not declared by the document',
		])
	})

	it('compares with the parsed copy for a validator that is no zod schema', async () => {
		expect(
			await issuesFor(
				{
					parse: (value) => ({
						id: (value as Record<string, unknown>).id,
					}),
				},
				{
					id: 'o1',
					secret: 'x',
				},
			),
		).toEqual([
			'secret: not declared by the document',
		])
	})

	it('keeps the keys a loose object or a record declares', async () => {
		const { call } = caller(
			json(200, {
				extra: 1,
				labels: {
					any: 'x',
				},
			}),
		)

		expect(
			await call({
				...read,
				validate: {
					responses: {
						200: z.looseObject({
							labels: z.record(z.string(), z.string()),
						}),
					},
					strict: true,
				},
			}),
		).toEqual({
			extra: 1,
			labels: {
				any: 'x',
			},
		})
	})

	it('wraps a body that does not match in SdkValidationError with the zod issues', async () => {
		const { call } = caller(
			json(200, {
				...valid,
				seller: {
					id: 1,
					name: 'Ada',
				},
			}),
		)

		const error = await rejection(call(strictGet))

		expect(error).toBeInstanceOf(SdkValidationError)
		expect((error as SdkValidationError).issues).toEqual([
			expect.stringMatching(/^seller\.id: /),
		])
		expect((error as Error).cause).toBeInstanceOf(z.ZodError)
	})

	it('reports a validator that throws something other than a zod error', async () => {
		const { call } = caller(json(200, {}))

		const error = await rejection(
			call({
				...read,
				validate: {
					responses: {
						200: {
							parse: () => {
								throw new Error('nope')
							},
						},
					},
					strict: true,
				},
			}),
		)

		expect((error as SdkValidationError).issues).toEqual([
			'(root): nope',
		])
	})

	it('without strict, keeps the old behaviour: the parsed copy, extra keys stripped, the raw error', async () => {
		const { call } = caller(
			json(200, {
				...valid,
				seller: {
					...valid.seller,
					secret: 'x',
				},
			}),
		)
		const loose: Operation = {
			...read,
			validate: {
				responses: {
					200: order,
				},
			},
		}

		expect(await call(loose)).toEqual({
			...valid,
			note: 'none',
		})

		const broken = caller(json(200, {}))
		const error = await rejection(broken.call(loose))

		expect(error).toBeInstanceOf(z.ZodError)
		expect(error).not.toBeInstanceOf(SdkValidationError)
	})
})

describe('validate.errors', () => {
	const problem = z.object({
		code: z.string(),
	})
	const create: Operation = {
		...post,
		errors: [
			'409',
			'4XX',
			'default',
		],
		validate: {
			errors: {
				'4xx': z.object({
					range: z.literal(true),
				}),
				'409': problem,
				default: z.object({
					fallback: z.literal(true),
				}),
			},
		},
	}

	it('resolves a declared error body that matches its schema', async () => {
		const { call } = caller(
			json(409, {
				code: 'conflict',
			}),
			{
				returns: 'result',
			},
		)

		expect(await call(create)).toMatchObject({
			error: {
				code: 'conflict',
			},
			ok: false,
			status: 409,
		})
	})

	it('throws SdkValidationError, not a result, for an error body that does not match', async () => {
		const { call } = caller(
			json(409, {
				message: 'conflict',
			}),
			{
				returns: 'result',
			},
		)

		const error = await call(create).catch((rejection: unknown) => rejection)

		expect(error).toBeInstanceOf(SdkValidationError)
		expect(error).not.toBeInstanceOf(SdkError)
		expect((error as SdkValidationError).status).toBe(409)
		expect((error as SdkValidationError).body).toEqual({
			message: 'conflict',
		})
		expect((error as SdkValidationError).issues).toEqual([
			expect.stringMatching(/^code: /),
		])
		expect((error as Error).message).toContain(
			'POST /items answered 409 with a body the document does not allow',
		)
	})

	it('picks the status, then its range, then default', async () => {
		const outcomes = [
			json(422, {
				range: true,
			}),
			json(503, {
				fallback: true,
			}),
			json(422, {
				code: 'x',
			}),
		]
		const { call } = caller(() => outcomes.shift()!(), {
			returns: 'result',
		})

		expect(await call(create)).toMatchObject({
			ok: false,
			status: 422,
		})
		expect(await call(create)).toMatchObject({
			ok: false,
			status: 503,
		})
		await expect(call(create)).rejects.toBeInstanceOf(SdkValidationError)
	})

	it('still throws SdkError with the checked body in data mode', async () => {
		const { call } = caller(
			json(409, {
				code: 'conflict',
			}),
		)

		const error = await call(create).catch((rejection: unknown) => rejection)

		expect(error).toBeInstanceOf(SdkError)
		expect((error as SdkError).body).toEqual({
			code: 'conflict',
		})
	})

	it('leaves a status without a validator unchecked', async () => {
		const { call } = caller(
			json(500, {
				anything: true,
			}),
			{
				returns: 'result',
			},
		)

		expect(
			await call({
				...create,
				validate: {
					errors: {
						'409': problem,
					},
				},
			}),
		).toMatchObject({
			error: {
				anything: true,
			},
			status: 500,
		})
	})

	it('applies strict to error bodies too', async () => {
		const { call } = caller(
			json(409, {
				code: 'conflict',
				stack: 'at db.ts:1',
			}),
			{
				returns: 'result',
			},
		)

		const error = await call({
			...create,
			validate: {
				...create.validate,
				strict: true,
			},
		}).catch((rejection: unknown) => rejection)

		expect((error as SdkValidationError).issues).toEqual([
			'stack: not declared by the document',
		])
	})
})
