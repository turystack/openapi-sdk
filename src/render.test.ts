import { describe, expect, it } from 'vitest'

import { indexNames, pascalName, renderIndex, renderSdk } from '@/render.js'

describe('pascalName', () => {
	it.each([
		[
			'acme',
			'Acme',
		],
		[
			'my-api',
			'MyApi',
		],
		[
			'Payments API',
			'PaymentsAPI',
		],
	])('%s → %s', (name, expected) => {
		expect(pascalName(name)).toBe(expected)
	})
})

describe('indexNames', () => {
	it('lists what index.ts exports besides the Kubb types', () => {
		expect(indexNames('acme')).toContain('AcmeError')
		expect(indexNames('acme')).toContain('createAcme')
	})
})

describe('renderSdk', () => {
	const base = {
		deprecated: false,
		optionsType: 'XOptions',
		responsesType: 'XResponses',
	}

	it('documents operations and nests them by namespace, sorted', () => {
		const source = renderSdk({
			banner: '// banner\n',
			name: 'acme',
			operations: [
				{
					...base,
					id: 'b_two',
					key: 'b.two',
					method: 'GET',
					name: 'two',
					namespace: 'b',
					path: '/b',
				},
				{
					...base,
					description: 'Same',
					id: 'root',
					key: 'root',
					method: 'GET',
					name: 'root',
					path: '/',
					summary: 'Same',
				},
				{
					...base,
					body: 'json',
					deprecated: true,
					description: 'Line one\nLine two',
					id: 'a_one',
					key: 'a.one',
					method: 'POST',
					name: 'one',
					namespace: 'a',
					path: '/a',
					query: {
						ids: {
							explode: false,
							style: 'form',
						},
					},
				},
			],
		})

		expect(source.startsWith('// banner\n')).toBe(true)
		expect(source).not.toContain('import * as schemas')
		expect(source.indexOf('"a.one"')).toBeLessThan(source.indexOf('"b.two"'))
		expect(source).toContain(
			'\t\t\t * Line one\n\t\t\t * Line two\n\t\t\t *\n\t\t\t * POST /a\n\t\t\t * @deprecated',
		)
		expect(source).toContain(
			'{"method":"POST","path":"/a","body":"json","query":{"ids":{"explode":false,"style":"form"}}}',
		)
		// A description equal to the summary is not printed twice.
		expect(source.match(/Same/g)).toHaveLength(1)
	})

	it('wires zod schemas only where there are some', () => {
		const source = renderSdk({
			banner: '',
			name: 'acme',
			operations: [
				{
					...base,
					id: 'a',
					key: 'a',
					method: 'POST',
					name: 'a',
					path: '/a',
					schemas: {
						body: 'aBody',
						responses: {
							200: 'a200',
						},
					},
				},
				{
					...base,
					id: 'b',
					key: 'b',
					method: 'GET',
					name: 'b',
					path: '/b',
					schemas: {
						responses: {},
					},
				},
			],
		})

		expect(source).toContain("import * as schemas from './schemas.js'")
		expect(source).toContain(
			'validate: { body: schemas.aBody, responses: { "200": schemas.a200 } } }',
		)
		expect(source).toContain('b: op<"b">({"method":"GET","path":"/b"}),')
	})
})

describe('renderIndex', () => {
	it('aliases the runtime error to the SDK name', () => {
		expect(renderIndex('acme', '')).toContain(
			'export { SdkError as AcmeError }',
		)
	})
})
