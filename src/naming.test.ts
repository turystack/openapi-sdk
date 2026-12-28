import { describe, expect, it } from 'vitest'

import {
	camelCase,
	defaultMethod,
	defaultNamespace,
	isValidName,
	nameFromPath,
} from '@/naming.js'

describe('camelCase', () => {
	it.each([
		[
			'Coupon',
			'coupon',
		],
		[
			'coupon codes',
			'couponCodes',
		],
		[
			'user-profile',
			'userProfile',
		],
		[
			'list_all_coupons',
			'listAllCoupons',
		],
		[
			'signInWithCodeRoute',
			'signInWithCodeRoute',
		],
		[
			'ADMIN',
			'admin',
		],
		[
			'OAuth',
			'oAuth',
		],
		[
			'HTTPStatus',
			'httpStatus',
		],
		[
			'API2',
			'api2',
		],
		[
			'  spaced  out  ',
			'spacedOut',
		],
		[
			'',
			'',
		],
	])('%s → %s', (input, expected) => {
		expect(camelCase(input)).toBe(expected)
	})
})

describe('defaultMethod', () => {
	it('uses the operationId, without the NestJS controller prefix', () => {
		expect(
			defaultMethod(
				{
					method: 'post',
					operationId: 'CouponController_create',
					path: '/c',
				},
				'/c',
			),
		).toBe('create')
		expect(
			defaultMethod(
				{
					method: 'post',
					operationId: 'redeem-code',
					path: '/c',
				},
				'/c',
			),
		).toBe('redeemCode')
	})

	it('derives the name from the relative path without an operationId', () => {
		expect(
			defaultMethod(
				{
					method: 'get',
					path: '/api/v1/coupons/{id}',
				},
				'/coupons/{id}',
			),
		).toBe('getCouponsById')
	})
})

describe('nameFromPath', () => {
	it('keeps the method alone for the root path', () => {
		expect(nameFromPath('get', '/')).toBe('get')
	})

	it('names each parameter with By', () => {
		expect(nameFromPath('delete', '/orgs/{org_id}/members/{memberId}')).toBe(
			'deleteOrgsByOrgIdMembersByMemberId',
		)
	})
})

describe('defaultNamespace', () => {
	it('camelCases the tag', () => {
		expect(defaultNamespace('Coupon Codes')).toBe('couponCodes')
	})
})

describe('isValidName', () => {
	it.each([
		[
			'create',
			true,
		],
		[
			'_private',
			true,
		],
		[
			'$',
			true,
		],
		[
			'2fa',
			false,
		],
		[
			'',
			false,
		],
		[
			'has space',
			false,
		],
		[
			'__proto__',
			false,
		],
		[
			'then',
			false,
		],
	])('%s → %s', (name, expected) => {
		expect(isValidName(name)).toBe(expected)
	})
})
