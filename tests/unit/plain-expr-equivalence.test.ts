/**
 * `compilePlainExpr` is a shortcut: for every expression it accepts, it must
 * answer what the reference form (nested `with`) answers. The reference is
 * reached through the same templates by an expression only it compiles.
 */
import { describe, expect, it } from "vitest";
import { Templates } from "../../src/index.js";
import { compilePlainExpr } from "../../src/plainExpr.js";

const engine = new Templates({ root: import.meta.dirname });

const data = {
	n: 3,
	price: 9.5,
	s: "a<b>&'\"",
	empty: "",
	nil: null,
	yes: true,
	list: [1, "two", null],
	user: { name: "Ada", tags: ["x", "y"], greet: (w: string) => `hi ${w}` },
	process: "from data",
};

function outcome(source: string): string {
	try {
		return engine.renderString(`{{ ${source} }}`, data);
	} catch (err) {
		return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
	}
}

/** A comment is refused by the shortcut and changes nothing else. */
const REFERENCE = " /* reference */";
const viaReference = (source: string): string => source + REFERENCE;

function generator(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return state / 2147483648;
	};
}

describe("inker > expressions compiled without `with`", () => {
	it("answers what the reference form answers", () => {
		const random = generator(7805);
		const pick = (from: readonly string[]): string =>
			from[Math.floor(random() * from.length)] ?? "n";
		const leaf = [
			"n",
			"price",
			"s",
			"empty",
			"nil",
			"yes",
			"list",
			"user",
			"missing",
			"process",
			"require",
			"undefined",
			"constructor",
			"Math.PI",
			"1",
			"2.5",
			"'q\\'s'",
			'"d"',
			"null",
			"true",
			"user.name",
			"user?.name",
			"nil?.x",
			"nil.x",
			"missing.y",
			"list[1]",
			"user.tags.length",
			"user.greet('B')",
			"price.toFixed(1)",
			"list.join('-')",
			"user.nope()",
			"s.length",
			"Math.max(n, 2)",
			"typeof missing",
			"typeof n",
			"user['name']",
		];
		const operators = [
			"+",
			"-",
			"*",
			"%",
			"/",
			"<",
			">",
			"<=",
			">=",
			"==",
			"===",
			"!=",
			"!==",
			"&&",
			"||",
			",",
		];
		const build = (depth: number): string => {
			const roll = random();
			if (depth === 0 || roll < 0.3) return pick(leaf);
			if (roll < 0.65)
				return `${build(depth - 1)} ${pick(operators)} ${build(depth - 1)}`;
			if (roll < 0.8)
				return `(${build(depth - 1)}) ? ${build(depth - 1)} : ${build(depth - 1)}`;
			if (roll < 0.9) return `!(${build(depth - 1)})`;
			return `(${build(depth - 1)} ?? ${pick(leaf)})`;
		};
		const different: string[] = [];
		let shortcuts = 0;
		for (let round = 0; round < 600; round++) {
			const source = build(3);
			if (compilePlainExpr(source) !== undefined) shortcuts++;
			const fast = outcome(source);
			// An error quotes its expression, comment included.
			const slow = outcome(viaReference(source)).replace(REFERENCE, "");
			if (fast !== slow) different.push(`${source}\n  ${fast}\n  ${slow}`);
		}
		expect(different).toEqual([]);
		expect(shortcuts).toBeGreaterThan(400);
	});

	it("reads the names an expression needs, once each", () => {
		expect(compilePlainExpr("line.gift ? line.a : other")?.names).toEqual([
			"line",
			"other",
		]);
		expect(compilePlainExpr("user?.name")?.names).toEqual(["user"]);
	});

	it.each([
		"helper(1)",
		"helper ?.(1)",
		"(helper)(1)",
		"((helper))(1)",
		"a = 1",
		"a++",
		"--a",
		"typeof / b/",
		"a / b / /c/",
		"x => x",
		"{ a: 1 }",
		"`t`",
		"...a",
		"new Foo",
		"this.a",
		"await a",
		"eval",
		"$s",
		"a // b",
		"é",
		"a.b = 2",
		"a &&= 1",
		"/re/.test(a)",
		"function f",
		"arguments",
	])("leaves `%s` to the reference form", (source) => {
		expect(compilePlainExpr(source)).toBeUndefined();
	});
});
