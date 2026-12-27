import { platform } from "node:process";
import { defineConfig } from "vitest/config";

// The pnpm-pack tooling tests spawn `pnpm pack` in a temp dir. On the Windows
// CI runner that path goes through `pnpm.cmd` + cmd.exe in an 8.3-short-name
// temp dir and is unreliable — but they verify the *package shape*, which is
// platform-independent and already covered on linux/macOS. Skip them on win32.
const win32PackagingSkips =
	platform === "win32"
		? [
				"tests/integration/published-shape.test.ts",
				"tests/integration/standalone-smoke.test.ts",
			]
		: [];

export default defineConfig({
	test: {
		// Every test runs twice: node lists walked on their first render, as an
		// application does it, then compiled from the first render on. A test
		// renders most templates once, and would never reach the compiled form.
		projects: [
			{ extends: true, test: { name: "walked" } },
			{
				extends: true,
				test: {
					name: "compiled",
					include: ["tests/unit/**/*.test.ts"],
					setupFiles: ["tests/setup/compiled.ts"],
					exclude: [
						"**/node_modules/**",
						// Both look at the walker itself: its expression cache, and the
						// comparison of the two forms.
						"tests/unit/expression-cache.test.ts",
						"tests/unit/compiled-equivalence.test.ts",
					],
				},
			},
		],
		environment: "node",
		include: ["tests/**/*.test.ts"],
			// `src/vendor/**` is generated from scripts/vendor/ and identical in every
			// package that carries it, so measuring it here counts the same lines N
			// times and holds this package to a floor for code it cannot change. The
			// behaviour is pinned where it broke: bay's quasar-bridge suite covers the
			// two manager shapes the loader has to accept.
		exclude: [
			"**/node_modules/**",
			"**/dist/**",
			...win32PackagingSkips,
		],
		coverage: {
			provider: "v8",
			include: ["src/**"],
			exclude: ["src/**/*.d.ts", "src/vendor/**"],
			reporter: ["text-summary", "json-summary"],
			// Re-baselined for the Rust-migration src/ surface (Story 55.1):
			// the 7 lex/parse/render TS modules moved to Rust (105 cargo tests),
			// leaving Templates + provider + loadNapi. Integer floors of the
			// post-migration measurement per cerebrum feedback_no_filler_tests
			// (lock today's reality, not an aspirational target).
			thresholds: {
				statements: 88,
				functions: 96,
				branches: 78,
				lines: 89,
			},
		},
	},
});
