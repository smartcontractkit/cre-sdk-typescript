import { Mode } from '@cre/generated/sdk/v1alpha/sdk_pb'
import { z } from 'zod'

// Zod schema for validating global host functions
const bytesSchema = z.union([z.instanceof(Uint8Array), z.custom<Uint8Array<ArrayBufferLike>>()])

export const globalHostBindingsSchema = z.object({
	switchModes: z.function({ input: [z.nativeEnum(Mode)], output: z.void() }),
	setRandomMode: z.function({ input: [z.nativeEnum(Mode)], output: z.void() }),
	log: z.function({ input: [z.string()], output: z.void() }),
	sendResponse: z.function({ input: [bytesSchema], output: z.number() }),
	versionV2: z.function({ input: [], output: z.void() }),
	callCapability: z.function({ input: [bytesSchema], output: z.number() }),
	awaitCapabilities: z.function({ input: [bytesSchema, z.number()], output: bytesSchema }),
	getSecrets: z.function({ input: [bytesSchema, z.number()], output: z.any() }),
	awaitSecrets: z.function({ input: [bytesSchema, z.number()], output: bytesSchema }),
	getWasiArgs: z.function({ input: [], output: z.string() }),
	now: z.function({ input: [], output: z.number() }),
	emitMetric: z.function({ input: [bytesSchema], output: z.number() }),
	sleep: z.function({ input: [z.number()], output: z.void() }),
})

type GlobalHostBindingsMap = z.infer<typeof globalHostBindingsSchema>

// Validate global host functions at runtime
const validateGlobalHostBindings = (): GlobalHostBindingsMap => {
	const globalFunctions = globalThis as unknown as Partial<GlobalHostBindingsMap>

	try {
		return globalHostBindingsSchema.parse(globalFunctions)
	} catch (error) {
		const missingFunctions = Object.keys(globalHostBindingsSchema.shape).filter(
			(key) => !(key in globalFunctions),
		)

		throw new Error(
			`Missing required global host functions: ${missingFunctions.join(', ')}. ` +
				`The CRE WASM runtime must provide these functions on globalThis. ` +
				`This usually means the workflow is being executed outside the CRE WASM environment, ` +
				`or the host runtime version is incompatible with this SDK version.`,
		)
	}
}

// Initialize validated global functions (lazy evaluation for testing)
let _hostBindings: GlobalHostBindingsMap | null = null

export const hostBindings = new Proxy({} as GlobalHostBindingsMap, {
	get(target, prop) {
		if (!_hostBindings) {
			_hostBindings = validateGlobalHostBindings()
		}
		return _hostBindings[prop as keyof GlobalHostBindingsMap]
	},
})
