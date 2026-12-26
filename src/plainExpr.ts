/**
 * Compiles the expressions templates are mostly made of (`line.sku`,
 * `total.toFixed(2)`, `line.gift ? 'a' : 'b'`) without `with`.
 *
 * V8 does not optimise a function whose names go through `with`, and the
 * reference form nests four of them. When every free name of an expression can
 * be read off its text, the names become parameters and the caller resolves
 * them in the same order. Anything not recognised here returns `undefined`:
 * the reference form stays the only one that decides what an expression means.
 */

/** A compiled expression and the names to pass it, in order. */
export interface PlainExpr {
	readonly names: readonly string[];
	readonly run: (...values: readonly unknown[]) => unknown;
}

// One token: a string, a number, a name, or an operator with no side effect
// and no scope of its own. Left out on purpose: `/` (division, regex or
// comment), braces, templates, `=>`, spread, assignments, `++` and `--`.
const TOKEN_RE =
	/\s+|"(?:[^"\\\n\r]|\\[^\n\r])*"|'(?:[^'\\\n\r]|\\[^\n\r])*'|\d+(?:\.\d+)?(?![\w$.])|[A-Za-z_$][\w$]*|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+(?!\+)|-(?!-)|[.()[\],?:<>!*%]/y;

const NAME_RE = /^[A-Za-z_$]/;

/** Words that are part of the syntax here, not names to look up. */
const OPERATOR_WORDS: ReadonlySet<string> = new Set([
	"true",
	"false",
	"null",
	"typeof",
	"instanceof",
	"in",
	"void",
]);

/** Words whose meaning is not a plain read, and the reference form's own names. */
const REFUSED_WORDS: ReadonlySet<string> = new Set(
	(
		"$u $g $h $s arguments async await break case catch class const continue " +
		"debugger default delete do else enum eval export extends finally for " +
		"function if implements import interface let new of package private " +
		"protected public return static super switch this throw try var while " +
		"with yield"
	).split(" "),
);

function freeNames(source: string): string[] | undefined {
	const names = new Set<string>();
	let previous = "";
	let pendingName = false;
	TOKEN_RE.lastIndex = 0;
	while (TOKEN_RE.lastIndex < source.length) {
		const token = TOKEN_RE.exec(source)?.[0];
		if (token === undefined) return undefined;
		if (token.trim() === "") continue;
		// `helper(x)`: `with` calls it with the scope as `this`, and a missing
		// one is reported by name. Both belong to the reference form.
		if (pendingName && token === "(") return undefined;
		const callable: boolean = pendingName;
		// `helper?.(x)` is still that call.
		pendingName = callable && token === "?.";
		if (
			NAME_RE.test(token) &&
			previous !== "." &&
			previous !== "?." &&
			!OPERATOR_WORDS.has(token)
		) {
			if (REFUSED_WORDS.has(token)) return undefined;
			names.add(token);
			pendingName = true;
		} else if (token === ")") {
			// `(helper)(x)` is the same call in parentheses.
			pendingName = callable || names.has(previous);
		}
		previous = token;
	}
	return [...names];
}

/** Compile `source`, or `undefined` when the reference form has to. */
export function compilePlainExpr(source: string): PlainExpr | undefined {
	const names = freeNames(source);
	if (names === undefined) return undefined;
	try {
		// Same trust boundary as the reference form: template source is code its
		// author wrote.
		const run: PlainExpr["run"] = new Function(
			`return function (${names.join(", ")}) { return (${source}\n); };`,
		)();
		return { names, run };
	} catch (cause) {
		// Not an expression: the reference form reports it.
		if (cause instanceof SyntaxError) return undefined;
		throw cause;
	}
}
