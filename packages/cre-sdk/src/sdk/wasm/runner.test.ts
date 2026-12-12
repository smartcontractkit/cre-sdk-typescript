import { afterEach, describe, expect, mock, test } from 'bun:test'
import { clone, create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { anyPack, anyUnpack, EmptySchema } from '@bufbuild/protobuf/wkt'
import {
	ConfigSchema,
	OutputsSchema,
} from '@cre/generated/capabilities/internal/basictrigger/v1/basic_trigger_pb'
import {
	AwaitSecretsRequestSchema,
	AwaitSecretsResponseSchema,
	CapabilityRestrictionType,
	type ExecuteRequest,
	ExecuteRequestSchema,
	type ExecutionResult,
	ExecutionResultSchema,
	GetSecretsRequestSchema,
	Mode,
	RequirementsSchema,
	type Restrictions,
	SecretResponseSchema,
	SecretResponsesSchema,
	SecretSchema,
	TeeType,
	type Trigger,
	TriggerSchema,
	type TriggerSubscriptionRequest,
	WorkflowExecutionMetadataSchema,
} from '@cre/generated/sdk/v1alpha/sdk_pb'
import type { Value as ProtoValue } from '@cre/generated/values/v1/values_pb'
import { BasicActionRestrictor } from '@cre/generated-sdk/capabilities/internal/basicaction/v1/basicaction_sdk_gen'
import { BasicCapability as BasicTriggerCapability } from '@cre/generated-sdk/capabilities/internal/basictrigger/v1/basic_sdk_gen'
import { cre } from '@cre/sdk/cre'
import { handlerInTee } from '@cre/sdk/workflow'
import { executionMetadata, type WorkflowExecutionMetadata } from '../execution-metadata'
import type { Runtime } from '../runtime'
import { Value } from '../utils'
import type { SecretsProvider } from '../workflow'
import { Runner } from './runner'

const anyConfig = Buffer.from('config')
const anyMaxResponseSize = 2048n
const basicTrigger = new BasicTriggerCapability()
const capID = BasicTriggerCapability.CAPABILITY_ID
const subscribeRequest = create(ExecuteRequestSchema, {
	request: { case: 'subscribe', value: create(EmptySchema) },
	maxResponseSize: anyMaxResponseSize,
	config: anyConfig,
})
const anyExecuteRequest = create(ExecuteRequestSchema, {
	request: {
		case: 'trigger',
		value: create(TriggerSchema, {
			id: 0n,
			payload: anyPack(OutputsSchema, create(OutputsSchema, { coolOutput: 'hi' })),
		}),
	},
	maxResponseSize: anyMaxResponseSize,
	config: anyConfig,
})
const anyPreHookRequest = create(ExecuteRequestSchema, {
	request: {
		case: 'preHook',
		value: create(TriggerSchema, {
			id: 0n,
			payload: anyPack(OutputsSchema, create(OutputsSchema, { coolOutput: 'hi' })),
		}),
	},
	maxResponseSize: anyMaxResponseSize,
	config: anyConfig,
})

type TestRunnerBindings = {
	versionV2: () => void
	sendResponse: (data: Uint8Array) => number
	getWasiArgs: () => string
	getSecrets: (data: Uint8Array | Uint8Array<ArrayBufferLike>, maxresponse: number) => any
	awaitSecrets: (
		data: Uint8Array | Uint8Array<ArrayBufferLike>,
		maxresponse: number,
	) => Uint8Array | Uint8Array<ArrayBufferLike>
}

const mockHostBindings: TestRunnerBindings = {
	sendResponse: mock(() => {
		return 0
	}),
	versionV2: mock(() => {}),
	getWasiArgs: mock(() => {
		throw new Error('override for tests')
	}),
	getSecrets: mock((data, maxResponseSize) => {
		throw new Error('override for tests')
	}),
	awaitSecrets: mock((data, maxResponseSize) => {
		throw new Error('override for tests')
	}),
}

const proxyHostBindings = {
	sendResponse: (data: Uint8Array) => {
		return mockHostBindings.sendResponse(data)
	},
	versionV2: () => {
		return mockHostBindings.versionV2()
	},
	getWasiArgs: () => {
		return mockHostBindings.getWasiArgs()
	},
	switchModes: mock(() => {}),
	setRandomMode: mock((_mode: Mode) => {}),
	log: (message: string) => {
		throw new Error('log called unexpectedly in test')
	},
	callCapability: (data: Uint8Array) => {
		throw new Error('callCapability called unexpectedly in test')
	},
	awaitCapabilities: (data: Uint8Array, id: number) => {
		throw new Error('awaitCapabilities called unexpectedly in test')
	},
	getSecrets: (data: Uint8Array, id: number) => {
		return mockHostBindings.getSecrets(data, id)
	},
	awaitSecrets: (data: Uint8Array, id: number) => {
		return mockHostBindings.awaitSecrets(data, id)
	},
	now: () => {
		throw new Error('now called unexpectedly in test')
	},
	sleep: () => {
		throw new Error('sleep called unexpectedly in test')
	},
}

Object.assign(globalThis, proxyHostBindings)

afterEach(() => {
	mock.restore()
})

describe('runner', () => {
	describe('run', () => {
		test('gathers subscriptions', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const runner = await getTestRunner(subscribeRequest)
			await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => {
						throw new Error('Must not be called during registration to tiggers')
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			expect(sentResponse!.result.case).toBe('triggerSubscriptions')
			const responseValue = sentResponse!.result.value! as TriggerSubscriptionRequest
			expect(responseValue.subscriptions.length).toBe(1)
			expect(responseValue.subscriptions[0].id).toBe(capID)
			expect(responseValue.subscriptions[0].method).toBe('Trigger')
			expect(responseValue.subscriptions[0].payload).toBeDefined()
			const actualConfig = anyUnpack(responseValue.subscriptions[0].payload!, ConfigSchema)!
			expect(actualConfig.name).toBe('foo')
			expect(actualConfig.number).toBe(10)
		})

		test('executes workflow', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const runner = await getTestRunner(anyExecuteRequest)
			await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), (runtime, trigger) => {
						expect(runtime.config).toBe(anyConfig.toString())
						expect(trigger.coolOutput).toBe('hi')
						return 10
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			expect(sentResponse!.result.case).toBe('value')
			expect(
				Value.wrap(sentResponse!.result.value as ProtoValue).unwrapToType({
					instance: 10,
				}),
			).toBe(10)
		})
	})

	describe('preHook', () => {
		const actionRestrictor = new BasicActionRestrictor()

		test('returns restrictions from preHook', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})

			const runner = await getTestRunner(anyPreHookRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10, {
						preHook: (config, triggerOutput) => {
							expect(config).toBe(anyConfig.toString())
							expect(triggerOutput.coolOutput).toBe('hi')

							return {
								capabilities: {
									restrictions: [actionRestrictor.limitPerformAction(2)],
									maxTotalCalls: 5,
									type: 'CAPABILITY_RESTRICTION_TYPE_CLOSED',
								},
								secrets: {
									restrictions: [
										{
											exactSecret: {
												id: 'db-password',
												namespace: 'infra',
											},
										},
									],
									maxSecrets: 1,
								},
							}
						},
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('restrictions')

			const restrictions = result.result.value as Restrictions
			const capabilities = restrictions.capabilities
			expect(capabilities).toBeDefined()
			expect(capabilities?.maxTotalCalls).toBe(5)
			expect(capabilities?.type).toBe(CapabilityRestrictionType.CLOSED)
			expect(capabilities?.restrictions.length).toBe(1)

			const methodRestriction = capabilities?.restrictions[0].restriction
			expect(methodRestriction?.case).toBe('method')
			expect(methodRestriction?.value?.id).toBe('basic-test-action@1.0.0')
			expect(methodRestriction?.value?.method).toBe('PerformAction')
			expect(methodRestriction?.value?.maxCalls).toBe(2)

			const secrets = restrictions.secrets
			expect(secrets).toBeDefined()
			expect(secrets?.maxSecrets).toBe(1)
			expect(secrets?.restrictions.length).toBe(1)

			const secretRestriction = secrets?.restrictions[0].restriction
			expect(secretRestriction?.case).toBe('exactSecret')
			if (secretRestriction?.case === 'exactSecret') {
				expect(secretRestriction.value.id).toBe('db-password')
				expect(secretRestriction.value.namespace).toBe('infra')
			}
		})

		test('runs when the host leaves config empty on a preHook request (regression for #314)', async () => {
			// Before the fix, `newRunnerHelper` ran `configHandler` on every phase, so a preHook
			// request with no `config` bytes threw "Failed to parse configuration: Unexpected end
			// of JSON input" before the hook was dispatched. The host leaves config empty on
			// preHook; the SDK now short-circuits parsing for that phase and the hook executes.
			const emptyConfigPreHook = create(ExecuteRequestSchema, {
				request: {
					case: 'preHook',
					value: create(TriggerSchema, {
						id: 0n,
						payload: anyPack(
							OutputsSchema,
							create(OutputsSchema, { coolOutput: 'hi' }),
						),
					}),
				},
				maxResponseSize: anyMaxResponseSize,
				// intentionally no `config` — mirrors the real host payload on preHook
			})

			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})

			setupArgs(emptyConfigPreHook)
			const runner = await Runner.newRunner<string>({
				// A permissive parser so the test fails on the real regression (configHandler
				// being called on preHook at all), not on parser-side strictness.
				configParser: (b) => Buffer.from(b).toString(),
			})
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10, {
						preHook: () => ({
							capabilities: {
								restrictions: [],
								maxTotalCalls: 1,
								type: 'CAPABILITY_RESTRICTION_TYPE_CLOSED',
							},
						}),
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('restrictions')
			const restrictions = result.result.value as Restrictions
			expect(restrictions.capabilities?.maxTotalCalls).toBe(1)
		})

		test('returns error when no preHook is registered', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const runner = await getTestRunner(anyPreHookRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10)]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('error')
			expect(result.result.value).toContain('no preHook registered')
		})

		test('returns error for out of bounds trigger id', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const outOfBoundsRequest = create(ExecuteRequestSchema, {
				request: {
					case: 'preHook',
					value: create(TriggerSchema, {
						id: 99n,
						payload: anyPack(OutputsSchema, create(OutputsSchema, { coolOutput: 'hi' })),
					}),
				},
				maxResponseSize: anyMaxResponseSize,
				config: anyConfig,
			})
			const runner = await getTestRunner(outOfBoundsRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10, {
						preHook: () => ({}),
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('error')
			expect(result.result.value).toContain('trigger not found')
		})

		test('returns error when payload is missing', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const noPayloadRequest = create(ExecuteRequestSchema, {
				request: {
					case: 'preHook',
					value: create(TriggerSchema, { id: 0n }),
				},
				maxResponseSize: anyMaxResponseSize,
				config: anyConfig,
			})
			const runner = await getTestRunner(noPayloadRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10, {
						preHook: () => ({}),
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('error')
			expect(result.result.value).toContain('trigger payload is missing')
		})

		test('selects correct handler with multiple triggers', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const secondTriggerRequest = structuredClone(anyPreHookRequest)
			const trigger = secondTriggerRequest.request.value as Trigger
			trigger.id = 1n

			const runner = await getTestRunner(secondTriggerRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 10),
					cre.handler(basicTrigger.trigger({ name: 'bar', number: 20 }), () => 20, {
						preHook: (_config, triggerOutput) => {
							expect(triggerOutput.coolOutput).toBe('hi')
							return {
								capabilities: {
									restrictions: [actionRestrictor.limitPerformAction(7)],
									maxTotalCalls: 7,
								},
							}
						},
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('restrictions')

			const restrictions = result.result.value as Restrictions
			expect(restrictions.capabilities?.maxTotalCalls).toBe(7)
			expect(restrictions.capabilities?.restrictions[0].restriction.value?.maxCalls).toBe(7)
		})

		test('subscribe reports preHook flag', async () => {
			var sentResponse: ExecutionResult | null = null
			mockHostBindings.sendResponse = mock((input) => {
				sentResponse = fromBinary(ExecutionResultSchema, input)
				return 0
			})
			const runner = await getTestRunner(subscribeRequest)
			await runner.run(async (_: string, __: SecretsProvider) => {
				return [
					cre.handler(basicTrigger.trigger({ name: 'no-hook', number: 1 }), () => 10),
					cre.handler(basicTrigger.trigger({ name: 'with-hook', number: 2 }), () => 20, {
						preHook: () => ({}),
					}),
				]
			})
			expect(sentResponse).toBeDefined()
			const result = sentResponse as unknown as ExecutionResult
			expect(result.result.case).toBe('triggerSubscriptions')
			const responseValue = result.result.value as TriggerSubscriptionRequest
			expect(responseValue.subscriptions.length).toBe(2)
			expect(responseValue.subscriptions[0].preHook).toBe(false)
			expect(responseValue.subscriptions[1].preHook).toBe(true)
		})
	})

	test('executes subscribe error', async () => {
		var sentResponse: ExecutionResult | null = null
		const anyError = 'error'
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			expect(sentResponse!.result.case).toBe('error')
			expect(sentResponse!.result.value).toBe(anyError)
			return 0
		})
		const runner = await getTestRunner(subscribeRequest)
		await runner.run((_: string, secretsProvider: SecretsProvider) => {
			throw new Error(anyError)
		})
	})

	test('executes subscribe resolve error', async () => {
		var sentResponse: ExecutionResult | null = null
		const anyError = 'error'
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			expect(sentResponse!.result.case).toBe('error')
			expect(sentResponse!.result.value).toBe(anyError)
			return 0
		})
		const runner = await getTestRunner(subscribeRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return Promise.reject(new Error(anyError))
		})
	})

	test('executes trigger error', async () => {
		var sentResponse: ExecutionResult | null = null
		const anyError = 'error'
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			expect(sentResponse!.result.case).toBe('error')
			expect(sentResponse!.result.value).toBe(anyError)
			return 0
		})
		const runner = await getTestRunner(anyExecuteRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			throw new Error(anyError)
		})
	})

	test('executes workflow with multiple triggers', async () => {
		var sentResponse: ExecutionResult | null = null
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			return 0
		})
		const testRequest = structuredClone(anyExecuteRequest)
		const trigger = testRequest.request.value as Trigger
		trigger.id = 1n

		const runner = await getTestRunner(testRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return [
				cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), (runtime, trigger) => {
					expect(runtime.config).toBe(anyConfig.toString())
					expect(trigger.coolOutput).toBe('hi')
					return 10
				}),
				cre.handler(basicTrigger.trigger({ name: 'bar', number: 20 }), (runtime, trigger) => {
					expect(runtime.config).toBe(anyConfig.toString())
					expect(trigger.coolOutput).toBe('hi')
					return 20
				}),
				cre.handler(basicTrigger.trigger({ name: 'baz', number: 30 }), (runtime, trigger) => {
					expect(runtime.config).toBe(anyConfig.toString())
					expect(trigger.coolOutput).toBe('hi')
					return 30
				}),
			]
		})
		expect(sentResponse).toBeDefined()
		expect(sentResponse!.result.case).toBe('value')
		expect(
			Value.wrap(sentResponse!.result.value as ProtoValue).unwrapToType({
				instance: 10,
			}),
		).toBe(20)
	})

	test('get secrets passes max response size', async () => {
		const anySecretResponse = create(SecretResponseSchema, {
			response: {
				case: 'secret',
				value: create(SecretSchema, {
					id: 'Bar',
					namespace: 'Foo',
					owner: 'Baz',
					value: 'Qux',
				}),
			},
		})
		const anySecretsResponse = create(SecretResponsesSchema, {
			responses: [anySecretResponse],
		})

		mockHostBindings.getSecrets = (data, maxResponseSize) => {
			const dataBytes = Array.isArray(data) ? new Uint8Array(data) : data
			const secretsRequest = fromBinary(GetSecretsRequestSchema, dataBytes)
			expect(secretsRequest.requests.length).toBe(1)
			expect(secretsRequest.requests[0].namespace).toBe('Foo')
			expect(secretsRequest.requests[0].id).toBe('Bar')
			expect(secretsRequest.callbackId).toBe(0)
			expect(maxResponseSize).toBe(Number(anyMaxResponseSize))
			return 0
		}

		mockHostBindings.awaitSecrets = (data, maxResponseSize) => {
			const dataBytes = Array.isArray(data) ? new Uint8Array(data) : data
			const awaitSecretsRequest = fromBinary(AwaitSecretsRequestSchema, dataBytes)
			expect(awaitSecretsRequest.ids.length).toBe(1)
			expect(awaitSecretsRequest.ids[0]).toBe(0)
			expect(maxResponseSize).toBe(Number(anyMaxResponseSize))

			// Create the proper AwaitSecretsResponse with a map
			const awaitSecretsResponse = create(AwaitSecretsResponseSchema, {
				responses: {
					0: anySecretsResponse,
				},
			})
			return toBinary(AwaitSecretsResponseSchema, awaitSecretsResponse)
		}

		const dr = getTestRunner(subscribeRequest)
		await (await dr).run(async (_: string, secretsProvider: SecretsProvider) => {
			const batched = await secretsProvider.getSecrets([{ namespace: 'Foo', id: 'Bar' }]).result()
			expect(Object.keys(batched)).toHaveLength(1)
			expect(batched['Bar'].namespace).toBe('Foo')
			expect(batched['Bar'].id).toBe('Bar')
			expect(batched['Bar'].owner).toBe('Baz')
			expect(batched['Bar'].value).toBe('Qux')

			// Keep compatibility coverage for single-secret API.
			const single = await secretsProvider.getSecret({ namespace: 'Foo', id: 'Bar' }).result()
			expect(single.namespace).toBe('Foo')
			expect(single.id).toBe('Bar')
			expect(single.owner).toBe('Baz')
			expect(single.value).toBe('Qux')
			return [cre.handler(basicTrigger.trigger({}), () => 10)]
		})
		expect(true).toBe(true)
	})
})

describe('handlerInTee', () => {
	test('specified list sets requirements on subscription', async () => {
		var sentResponse: ExecutionResult | null = null
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			return 0
		})
		const runner = await getTestRunner(subscribeRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return [
				handlerInTee(basicTrigger.trigger({ name: 'foo', number: 10 }), (runtime, trigger) => 0, [
					{ tee: 'nitro', regions: ['us-west-2'] },
				]),
			]
		})
		expect(sentResponse).toBeDefined()
		expect(sentResponse!.result.case).toBe('triggerSubscriptions')
		const subs = (sentResponse!.result.value as TriggerSubscriptionRequest).subscriptions
		expect(subs.length).toBe(1)
		const expected = create(RequirementsSchema, {
			tee: {
				item: {
					case: 'teeTypesAndRegions',
					value: {
						teeTypeAndRegions: [{ type: TeeType.AWS_NITRO, regions: ['us-west-2'] }],
					},
				},
			},
		})
		expect(toBinary(RequirementsSchema, subs[0].requirements!)).toEqual(
			toBinary(RequirementsSchema, expected),
		)
	})

	test('any tee with regions sets requirements on subscription', async () => {
		var sentResponse: ExecutionResult | null = null
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			return 0
		})
		const runner = await getTestRunner(subscribeRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return [
				handlerInTee(basicTrigger.trigger({ name: 'foo', number: 10 }), (runtime, trigger) => 0, {
					regions: ['us-west-2'],
				}),
			]
		})
		expect(sentResponse).toBeDefined()
		expect(sentResponse!.result.case).toBe('triggerSubscriptions')
		const subs = (sentResponse!.result.value as TriggerSubscriptionRequest).subscriptions
		expect(subs.length).toBe(1)
		const expected = create(RequirementsSchema, {
			tee: {
				item: {
					case: 'anyRegions',
					value: { regions: ['us-west-2'] },
				},
			},
		})
		expect(toBinary(RequirementsSchema, subs[0].requirements!)).toEqual(
			toBinary(RequirementsSchema, expected),
		)
	})

	test('regular handler has no requirements on subscription', async () => {
		var sentResponse: ExecutionResult | null = null
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			return 0
		})
		const runner = await getTestRunner(subscribeRequest)
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return [cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 0)]
		})
		expect(sentResponse).toBeDefined()
		expect(sentResponse!.result.case).toBe('triggerSubscriptions')
		const subs = (sentResponse!.result.value as TriggerSubscriptionRequest).subscriptions
		expect(subs.length).toBe(1)
		expect(subs[0].requirements).toBeUndefined()
	})

	test('tee handler callback receives TeeRuntime', async () => {
		var sentResponse: ExecutionResult | null = null
		mockHostBindings.sendResponse = mock((input) => {
			sentResponse = fromBinary(ExecutionResultSchema, input)
			return 0
		})
		const runner = await getTestRunner(anyExecuteRequest)
		let callbackInvoked = false
		await runner.run(async (_: string, secretsProvider: SecretsProvider) => {
			return [
				handlerInTee(
					basicTrigger.trigger({ name: 'foo', number: 10 }),
					(runtime, trigger) => {
						callbackInvoked = true
						expect(runtime).toBeDefined()
						// TeeRuntime has reportFromDon and usingTheDons; Runtime does not
						expect(typeof (runtime as any).reportFromDon).toBe('function')
						return 0
					},
					[{ tee: 'nitro', regions: ['us-west-2'] }],
				),
			]
		})
		expect(callbackInvoked).toBe(true)
	})

	test('tee handler uses node-mode randomness', async () => {
		mockHostBindings.sendResponse = mock(() => 0)
		proxyHostBindings.setRandomMode.mockClear()
		const runner = await getTestRunner(anyExecuteRequest)
		let callsDuringHandler: Mode[][] = []
		await runner.run(async () => [
			handlerInTee(basicTrigger.trigger({ name: 'foo', number: 10 }), () => {
				callsDuringHandler = proxyHostBindings.setRandomMode.mock.calls.map((c) => [...c])
				return 0
			}, [{ tee: 'nitro', regions: ['us-west-2'] }]),
		])
		expect(callsDuringHandler).toEqual([[Mode.NODE]])
	})

	test('regular handler does not change randomness mode', async () => {
		mockHostBindings.sendResponse = mock(() => 0)
		proxyHostBindings.setRandomMode.mockClear()
		const runner = await getTestRunner(anyExecuteRequest)
		await runner.run(async () => [
			cre.handler(basicTrigger.trigger({ name: 'foo', number: 10 }), () => 0),
		])
		expect(proxyHostBindings.setRandomMode).not.toHaveBeenCalled()
	})
})

function setupArgs(request: ExecuteRequest, preCheck?: () => void) {
	const serialized = toBinary(ExecuteRequestSchema, request)
	const encoded = Buffer.from(serialized).toString('base64')

	// Update the mock to return the specific request
	mockHostBindings.getWasiArgs = mock(() => {
		preCheck?.()
		return JSON.stringify(['program', encoded])
	})
}

function getTestRunner(request: ExecuteRequest): Promise<Runner<string>> {
	setupArgs(request)
	return Runner.newRunner<string>({
		configParser: (b) => {
			const stringConfig = Buffer.from(b).toString()
			expect(stringConfig).toBe(anyConfig.toString())
			return stringConfig
		},
	})
}

describe('runner execution metadata', () => {
	const fixtureDonID = 17
	const nextDonID = 19
	const fixtureFaultTolerance = 3
	const zeroFaultTolerance = 0
	const triggerNumber = 10
	const successfulResponseStatus = 0
	const expectedResponseCount = 1
	const nextExecutionID = 'e48ddcb9c9fdca45b68f7d37d1dc8bcb29df3777b3ece2f01c14d54872d44f01'
	const expectedMetadata: WorkflowExecutionMetadata = {
		workflowID: '0020350fb4f89856a031268826d6e9b9340996637aa27859baa7b07db58bb020',
		executionID: '9f38bdece8892b3452c401a7a2d5a170f078ab9b2c98c591e24028ce94b33ed2',
		workflowOwner: '5366890c26e8737b89d9084b4c632f7de73d1674',
		donID: fixtureDonID,
		donF: fixtureFaultTolerance,
	}
	const expectedEmptyMetadata: WorkflowExecutionMetadata = {
		workflowID: '',
		executionID: '',
		workflowOwner: '',
		donID: 0,
		donF: 0,
	}
	const expectedPartialMetadata = {
		...expectedEmptyMetadata,
		workflowID: expectedMetadata.workflowID,
	}
	const expectedWithoutExecutionID = { ...expectedMetadata, executionID: '' }
	const expectedMetadataWithZeroF = { ...expectedMetadata, donF: zeroFaultTolerance }
	const expectedNextMetadata = {
		...expectedMetadata,
		executionID: nextExecutionID,
		donID: nextDonID,
		donF: zeroFaultTolerance,
	}

	const wireMetadata = {
		workflowId: expectedMetadata.workflowID,
		executionId: expectedMetadata.executionID,
		workflowOwner: expectedMetadata.workflowOwner,
		donId: expectedMetadata.donID,
		donF: expectedMetadata.donF,
	}

	for (const mode of ['DON', 'TEE'] as const) {
		test.each([
			{ name: 'absent', input: undefined, expected: expectedEmptyMetadata },
			{ name: 'empty message', input: {}, expected: expectedEmptyMetadata },
			{ name: 'populated', input: wireMetadata, expected: expectedMetadata },
			{
				name: 'partial message',
				input: { workflowId: expectedMetadata.workflowID },
				expected: expectedPartialMetadata,
			},
			{
				name: 'empty execution ID',
				input: { ...wireMetadata, executionId: '' },
				expected: expectedWithoutExecutionID,
			},
			{
				name: 'zero F',
				input: { ...wireMetadata, donF: zeroFaultTolerance },
				expected: expectedMetadataWithZeroF,
			},
		])(`${mode} receives $name metadata through request decoding`, async (tc) => {
			// Setup. Other host operations throw through the existing bindings.
			const request = clone(ExecuteRequestSchema, anyExecuteRequest)
			request.executionMetadata =
				tc.input === undefined ? undefined : create(WorkflowExecutionMetadataSchema, tc.input)
			const responses: ExecutionResult[] = []
			mockHostBindings.sendResponse = mock((bytes) => {
				responses.push(fromBinary(ExecutionResultSchema, bytes))
				return successfulResponseStatus
			})
			const trigger = basicTrigger.trigger({ name: 'metadata', number: triggerNumber })
			const entry =
				mode === 'TEE'
					? handlerInTee(trigger, executionMetadata<string>, [
							{ tee: 'nitro', regions: ['us-west-2'] },
						])
					: cre.handler(trigger, executionMetadata<string>)
			const runner = await getTestRunner(request)

			// Execute.
			await runner.run(() => [entry])

			// Verify outside the callback, whose errors the runner catches.
			expect(responses).toHaveLength(expectedResponseCount)
			const [response] = responses
			expect(response.result.case).toBe('value')
			const value = Value.wrap(response.result.value as ProtoValue)
			expect(value.unwrap()).toEqual(tc.expected)
		})
	}

	test.each([
		{ name: 'absent metadata', input: undefined, expected: expectedEmptyMetadata },
		{ name: 'empty metadata', input: {}, expected: expectedEmptyMetadata },
		{
			name: 'a new execution and DON snapshot',
			input: {
				...wireMetadata,
				executionId: nextExecutionID,
				donId: nextDonID,
				donF: zeroFaultTolerance,
			},
			expected: expectedNextMetadata,
		},
	])('does not retain previous values for $name', async (tc) => {
		// Setup fresh requests for both invocations.
		const expectedInvocations = [expectedMetadata, tc.expected]
		const first = clone(ExecuteRequestSchema, anyExecuteRequest)
		first.executionMetadata = create(WorkflowExecutionMetadataSchema, wireMetadata)
		const next = clone(ExecuteRequestSchema, anyExecuteRequest)
		next.executionMetadata =
			tc.input === undefined ? undefined : create(WorkflowExecutionMetadataSchema, tc.input)
		const seen: WorkflowExecutionMetadata[] = []
		mockHostBindings.sendResponse = mock(() => successfulResponseStatus)
		const workflow = () => [
			cre.handler(
				basicTrigger.trigger({ name: 'metadata', number: triggerNumber }),
				(runtime: Runtime<string>) => {
					const metadata = executionMetadata(runtime)
					seen.push(metadata)
					return metadata
				},
			),
		]

		// Execute.
		await (await getTestRunner(first)).run(workflow)
		await (await getTestRunner(next)).run(workflow)

		// Verify.
		expect(seen).toEqual(expectedInvocations)
	})
})
