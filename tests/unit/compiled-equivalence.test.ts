/**
 * A compiled node list is a shortcut: it must answer what the walker answers,
 * HTML and errors (message, code, line, column, template) alike.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
	InkerError,
	type InkerTag,
	SafeString,
	Templates,
} from "../../src/index.js";
import { compilation } from "../../src/renderNode.js";

const initial = compilation.after;
afterEach(() => {
	compilation.after = initial;
});

const wrap: InkerTag = {
	tagName: "wrap",
	block: true,
	seekable: true,
	compile(_parser, buffer, token) {
		buffer.writeRaw("[");
		const body = token.renderBody({ extra: "E" });
		// Not awaited here: its failure would be reported as unhandled.
		if (typeof body !== "string") body.catch(() => {});
		buffer.writeRaw(String(body));
		buffer.writeRaw("]");
	},
};

function engine(): Templates {
	const templates = new Templates({
		root: import.meta.dirname,
		helpers: new Map<string, (...args: unknown[]) => unknown>([
			["up", (v) => String(v).toUpperCase()],
			[
				"boom",
				() => {
					throw new Error("boom");
				},
			],
			[
				"nofn",
				() => {
					throw new TypeError("item is not a function");
				},
			],
			["raw", (v) => new SafeString(`<b>${String(v)}</b>`)],
			[
				"self",
				function (this: object) {
					return "up" in this;
				},
			],
			["later", (v) => Promise.resolve(v)],
			[
				"reject",
				() => ({
					// Rejects only once awaited: a synchronous render never does.
					// biome-ignore lint/suspicious/noThenProperty: a thenable is the point.
					then: (_done: unknown, fail: (cause: Error) => void) =>
						fail(new Error("rejected")),
				}),
			],
		]),
	});
	templates.registerTag(wrap);
	return templates;
}

const data = (): Record<string, unknown> => ({
	n: 3,
	s: "a<b>&'\"`\u2028",
	nil: null,
	yes: true,
	list: [1, "two", null, { name: "<x>" }],
	pairs: [["k1", 1], ["k2", 2], "odd"],
	rows: [
		{ name: "r1", tags: ["x", "<y>"], on: true },
		{ name: "r2", tags: [], on: false },
	],
	obj: { a: 1, "b<": 2, constructor: "c" },
	map: new Map([["m", { name: "mm" }]]),
	set: new Set([1, 2]),
	empty: [],
	word: "h\u{1f600}",
	fmt: (v: unknown) => `f(${String(v)})`,
	promised: Promise.resolve("P<"),
	unprintable: Object.create(null),
});

async function outcome(
	template: string,
	after: number,
	sync: boolean,
): Promise<string> {
	compilation.after = after;
	const templates = engine();
	templates.registerTemplate("t", { template });
	const state = data();
	try {
		return sync
			? templates.renderSync("t", state)
			: await templates.render("t", state);
	} catch (err) {
		if (!(err instanceof Error)) return String(err);
		const at =
			err instanceof InkerError
				? `${err.code} ${err.filename}:${err.line}:${err.col}`
				: "";
		return `${err.name}: ${err.message} ${at}`;
	}
}

async function same(template: string): Promise<string> {
	let html = "";
	for (const sync of [true, false]) {
		const walked = await outcome(template, Number.POSITIVE_INFINITY, sync);
		html = await outcome(template, 0, sync);
		expect(html, template).toBe(walked);
	}
	return html;
}

function generator(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return state / 2147483648;
	};
}

describe("inker > compiled node lists", () => {
	it("answer what the walker answers on random templates", async () => {
		const random = generator(7817);
		const pick = (from: readonly string[]): string =>
			from[Math.floor(random() * from.length)] ?? "n";
		const expressions = [
			"n",
			"s",
			"nil",
			"yes",
			"item",
			"item.name",
			"row.name",
			"row.tags",
			"k",
			"v",
			"local",
			"local.name",
			"missing",
			"missing.x",
			"item?.name",
			"n / 2",
			"n + 1",
			"up(item)",
			"up(s)",
			"up(n / 2) + up(item)",
			"raw(s)",
			"boom()",
			"nofn()",
			"self()",
			"fmt(n)",
			"fmt(item)",
			"typo(n)",
			"item(1)",
			"item.nope()",
			"up(n).nope()",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: template source.
			"`t${n}`",
			"[n, item].join('-')",
			"{ a: 1 }.a",
			"$lineNumber",
			"$filename",
			"promised",
			"later(item)",
			"later(null)",
			"reject()",
			"unprintable",
			"row.on ? 'yes' : 'no'",
			"list.length",
			"Math.max(n, 5)",
			"process",
			"typeof up",
			"item instanceof n",
			"undefined",
			"word",
		];
		const iterables = [
			"list",
			"pairs",
			"rows",
			"obj",
			"map",
			"set",
			"empty",
			"word",
			"item",
			"row.tags",
			"rows.slice(1)",
			"missing",
			"n",
			"later(list)",
			"[1, 2]",
			"{ z: 1 }",
		];
		const bindings = [
			"item",
			"row",
			"(item, k)",
			"(row, n)",
			"[k, v]",
			"(item, item)",
			"local",
		];
		const block = (depth: number): string => {
			let out = "";
			for (let left = 1 + Math.floor(random() * 4); left > 0; left--) {
				const roll = random();
				if (roll < 0.15)
					out += `text ${pick(["<i>", "$" + "{n}", "\\n", "'\"`"])}\n`;
				else if (roll < 0.4) out += `{{ ${pick(expressions)} }}\n`;
				else if (roll < 0.45) out += `{{{ ${pick(expressions)} }}}\n`;
				else if (roll < 0.55)
					out += `@let(${pick(["local", "item", "n"])} = ${pick(expressions)})\n`;
				else if (roll < 0.6)
					out +=
						"@let({ name, tags = 'none' } = rows[0])\n{{ name }}{{ tags }}\n";
				else if (roll < 0.65)
					out += `@assign(${pick(["n", "local", "item", "fresh"])} = ${pick(expressions)})\n`;
				else if (depth === 0) out += "-\n";
				else if (roll < 0.77)
					out += `@if(${pick(expressions)})\n${block(depth - 1)}@else\n${block(depth - 1)}@end\n`;
				else if (roll < 0.81)
					out += `@wrap()\n{{ extra }}${block(depth - 1)}@endwrap\n`;
				else
					out += `@each(${pick(bindings)} in ${pick(iterables)})\n${block(depth - 1)}${random() < 0.3 ? `@else\n${block(depth - 1)}` : ""}@end\n`;
			}
			return out;
		};
		let rendered = 0;
		for (let round = 0; round < 300; round++) {
			if (!/^\w*Error/.test(await same(block(3)))) rendered++;
		}
		// Enough of them reach the end, rather than all stopping on an error.
		expect(rendered).toBeGreaterThan(30);
	}, 30_000);

	it.each([
		["a binding read by its own definition", "@let(n = n + 1)\n{{ n }}"],
		[
			"a loop variable over its own iterable",
			"@each(rows in rows)\n{{ rows.name }}\n@end",
		],
		["a binding JavaScript reserves", "@each(let in list)\n{{ 1 }}\n@end"],
		["parentheses that close early", "{{ n), (s }}"],
		// biome-ignore lint/suspicious/noTemplateCurlyInString: template source.
		["text that looks like code", "`${n}` \\ ${s} */ </script>"],
		[
			"a name of the generated code",
			"@let($$o = 1)\n{{ $$o }}{{ $$h }}{{ $$p }}",
		],
		[
			"a helper called on a loop variable",
			"@each(row in rows)\n{{ up(row.name) }}{{ row.tags.length / 2 }}\n@end",
		],
		[
			"an error inside a loop",
			"@each(row in rows)\n\n  {{ row.missing.x }}\n@end",
		],
	])("%s", async (_what, template) => {
		await same(template);
	});

	it("keeps the scope of a file rendered many times", async () => {
		compilation.after = 1;
		const templates = engine();
		templates.registerTemplate("page", {
			template:
				"@let(x = n)\n@each(i in list)\n@assign(x = x + 1)\n@end\n{{ x }}",
		});
		const pages = [1, 2, 3].map((n) =>
			templates.renderSync("page", { n, list: [0, 0] }).trim(),
		);
		expect(pages).toEqual(["3", "4", "5"]);
	});
});
