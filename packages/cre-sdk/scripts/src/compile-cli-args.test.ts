import { describe, expect, test } from 'bun:test'
import { parseCompileCliArgs } from './compile-cli-args'

describe('parseCompileCliArgs', () => {
	test('parses positional input and output', () => {
		const parsed = parseCompileCliArgs(['src/workflow.ts', 'dist/workflow.wasm'])
		expect(parsed).toEqual({
			inputPath: 'src/workflow.ts',
			outputPath: 'dist/workflow.wasm',
			skipTypeChecks: false,
			minify: true,
		})
	})

	test('parses --skip-type-checks flag', () => {
		const parsed = parseCompileCliArgs(['src/workflow.ts', '--skip-type-checks'])
		expect(parsed).toEqual({
			inputPath: 'src/workflow.ts',
			outputPath: undefined,
			skipTypeChecks: true,
			minify: true,
		})
	})

	test('parses --no-minify flag', () => {
		const parsed = parseCompileCliArgs(['src/workflow.ts', '--no-minify'])
		expect(parsed).toEqual({
			inputPath: 'src/workflow.ts',
			outputPath: undefined,
			skipTypeChecks: false,
			minify: false,
		})
	})

	test('parses both flags in any order', () => {
		expect(parseCompileCliArgs(['--no-minify', 'src/workflow.ts', '--skip-type-checks'])).toEqual({
			inputPath: 'src/workflow.ts',
			outputPath: undefined,
			skipTypeChecks: true,
			minify: false,
		})
		expect(parseCompileCliArgs(['--skip-type-checks', 'src/workflow.ts', '--no-minify'])).toEqual({
			inputPath: 'src/workflow.ts',
			outputPath: undefined,
			skipTypeChecks: true,
			minify: false,
		})
	})

	test('throws on unknown flags', () => {
		expect(() => parseCompileCliArgs(['src/workflow.ts', '--foo'])).toThrow('Unknown option: --foo')
	})

	test('throws on too many positional args', () => {
		expect(() => parseCompileCliArgs(['src/workflow.ts', 'dist/workflow.wasm', 'extra'])).toThrow(
			'Too many positional arguments.',
		)
	})
})
