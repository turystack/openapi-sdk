import { describe, expect, it } from 'vitest'

import { buildModel, SdkModelError } from '@/model.js'

type Op = Record<string, unknown>

function doc(paths: Record<string, Record<string, Op>>) {
	return {
		info: {
			title: 'T',
			version: '1',
		},
		openapi: '3.0.3',
		paths,
	}
}

const ok = {
	responses: {
		200: {
			description: 'ok',
		},
	},
}

function problems(run: () => unknown): string[] {
	try {
		run()
	} catch (error) {
		expect(error).toBeInstanceOf(SdkModelError)
		return (error as SdkModelError).problems
	}
	throw new Error('expected buildModel to throw')
}

describe('buildModel', () => {
	it('puts tagged operations under the camelCased tag and untagged ones on the root', () => {
		const { operations } = buildModel(
			doc({
				'/coupons': {
					get: {
						...ok,
						operationId: 'list',
						tags: [
							'Coupon Codes',
						],
					},
				},
				'/health': {
					get: {
						...ok,
						operationId: 'health',
					},
				},
			}),
		)

		expect(operations.map((operation) => operation.key)).toEqual([
			'couponCodes.list',
			'health',
		])
		expect(operations[0]).toMatchObject({
			method: 'GET',
			name: 'list',
			namespace: 'couponCodes',
			path: '/coupons',
		})
		expect(operations[1]!.namespace).toBeUndefined()
	})

	it('separates equal operationIds by tag and rewrites them to unique ids', () => {
		const input = doc({
			'/admin/profile': {
				get: {
					...ok,
					operationId: 'profile',
					tags: [
						'Admin',
					],
				},
			},
			'/backoffice/profile': {
				get: {
					...ok,
					operationId: 'profile',
					tags: [
						'Backoffice',
						'Extra',
					],
				},
			},
		})
		const { operations, spec } = buildModel(input)

		expect(
			operations.map((operation) => [
				operation.key,
				operation.id,
			]),
		).toEqual([
			[
				'admin.profile',
				'admin_profile',
			],
			[
				'backoffice.profile',
				'backoffice_profile',
			],
		])
		const paths = spec.paths as Record<string, Record<string, Op>>
		expect(paths['/admin/profile']!.get!.operationId).toBe('admin_profile')
		// The input document is left untouched.
		expect(input.paths['/admin/profile']!.get!.operationId).toBe('profile')
	})

	it('suffixes ids whose letters collide once Kubb PascalCases them', () => {
		const { operations } = buildModel(
			doc({
				'/a': {
					get: {
						...ok,
						operationId: 'redeem',
						tags: [
							'couponCodes',
						],
					},
				},
				'/b': {
					get: {
						...ok,
						operationId: 'codesRedeem',
						tags: [
							'coupon',
						],
					},
				},
			}),
		)

		expect(operations.map((operation) => operation.id)).toEqual([
			'couponCodes_redeem',
			'coupon_codesRedeem2',
		])
	})

	it('derives names from the path past the prefix every path shares', () => {
		const { operations } = buildModel(
			doc({
				'/api/v1/coupons': {
					get: {
						...ok,
						tags: [
							'Coupon',
						],
					},
				},
				'/api/v1/coupons/{id}': {
					get: {
						...ok,
						tags: [
							'Coupon',
						],
					},
				},
			}),
		)

		expect(operations.map((operation) => operation.key)).toEqual([
			'coupon.getCoupons',
			'coupon.getCouponsById',
		])
	})

	it('keeps the summary, description and deprecation', () => {
		const { operations } = buildModel(
			doc({
				'/x': {
					get: {
						...ok,
						deprecated: true,
						description: 'D',
						operationId: 'x',
						summary: 'S',
					},
				},
			}),
		)

		expect(operations[0]).toMatchObject({
			deprecated: true,
			description: 'D',
			summary: 'S',
		})
	})

	it('applies naming overrides with the default as a starting point', () => {
		const { operations } = buildModel(
			doc({
				'/x': {
					get: {
						...ok,
						operationId: 'fetchX',
						tags: [
							'Things',
						],
					},
				},
			}),
			{
				method: (operation, fallback) =>
					operation.method === 'get'
						? fallback.replace(/^fetch/, 'get')
						: fallback,
				namespace: (_, fallback) => `${fallback}Api`,
			},
		)

		expect(operations[0]!.key).toBe('thingsApi.getX')
	})

	it('reports every collision at once instead of picking a winner', () => {
		const found = problems(() =>
			buildModel(
				doc({
					'/a': {
						get: {
							...ok,
							operationId: 'list',
							tags: [
								'T',
							],
						},
						post: {
							...ok,
							operationId: 'list',
							tags: [
								'T',
							],
						},
					},
					'/b': {
						get: {
							...ok,
							operationId: 't',
						},
					},
				}),
			),
		)

		expect(found).toEqual([
			'GET /a and POST /a both become "t.list"; rename one with naming.method or a distinct operationId',
			'untagged GET /b becomes "t", which is also the name of a tag; rename it with naming.method',
		])
	})

	it('rejects names that are not identifiers and $ref path items', () => {
		const found = problems(() =>
			buildModel(
				doc({
					'/a': {
						get: {
							...ok,
							operationId: '2fa',
						},
					},
					'/b': {
						get: {
							...ok,
							operationId: 'ok',
							tags: [
								'9lives',
							],
						},
					},
					'/c': {
						$ref: '#/x',
					} as never,
				}),
			),
		)

		expect(found).toHaveLength(3)
		expect(found[0]).toContain('"2fa" is not a valid method name')
		expect(found[1]).toContain('tag "9lives" becomes "9lives"')
		expect(found[2]).toContain('path items behind a $ref are not supported')
	})

	it('accepts a document without paths', () => {
		expect(
			buildModel({
				openapi: '3.1.0',
			}).operations,
		).toEqual([])
	})

	it('ignores entries that are not operations', () => {
		const { operations } = buildModel(
			doc({
				'/a': {
					get: {
						...ok,
						operationId: 'a',
					},
					parameters: [] as never,
					summary: 'x' as never,
				},
			}),
		)

		expect(operations).toHaveLength(1)
	})
})
