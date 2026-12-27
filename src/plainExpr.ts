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

/** An expression ready to be placed in generated code (`compileNodes`). */
export interface ScannedExpr {
	/** Names read as values, to declare around `code`. */
	readonly names: readonly string[];
	/** Names called directly (`money(x)`): `code` calls them on `$$h`. */
	readonly calls: readonly string[];
	readonly code: string;
}

// One token: a string, a number, a name, or an operator with no side effect
// and no scope of its own. `/` is read as a division, and only after an operand.
// Left out on purpose: comments, regular expressions, braces, templates, `=>`,
// spread, assignments, `++` and `--`.
const TOKEN_RE =
	/\s+|"(?:[^"\\\n\r]|\\[^\n\r])*"|'(?:[^'\\\n\r]|\\[^\n\r])*'|\d+(?:\.\d+)?(?![\w$.])|[A-Za-z_$][\w$]*|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+(?!\+)|-(?!-)|\/(?![/*])|[.()[\],?:<>!*%]/y;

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

const DIVISION_REFUSED_AFTER: ReadonlySet<string> = new Set([
	"typeof",
	"instanceof",
	"in",
	"void",
]);

/** Whether a `/` after `token` divides, rather than opening a regular expression. */
function endsOperand(token: string): boolean {
	return /[\w$"')\]]$/.test(token) && !DIVISION_REFUSED_AFTER.has(token);
}

function scan(source: string): ScannedExpr | undefined {
	const names = new Set<string>();
	const calls = new Set<string>();
	let code = "";
	// The name just read, while it could still turn out to be a callee.
	let callee: { readonly name: string; readonly at: number } | undefined;
	const read = (): void => {
		if (callee !== undefined) names.add(callee.name);
		callee = undefined;
	};
	let previous = "";
	let pendingName = false;
	TOKEN_RE.lastIndex = 0;
	while (TOKEN_RE.lastIndex < source.length) {
		const token = TOKEN_RE.exec(source)?.[0];
		if (token === undefined) return undefined;
		if (token.trim() === "") {
			code += token;
			continue;
		}
		if (token === "/" && !endsOperand(previous)) return undefined;
		if (callee !== undefined && token === "(") {
			// `helper(x)`: called on the object the name was found on, as `with`
			// does.
			calls.add(callee.name);
			code = `${code.slice(0, callee.at)}$$h.${code.slice(callee.at)}`;
			callee = undefined;
			pendingName = false;
		}
		read();
		// The same call in another spelling belongs to the reference form.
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
			callee = { name: token, at: code.length };
			pendingName = true;
		} else if (token === ")") {
			// `(helper)(x)` is the same call in parentheses.
			pendingName = callable || names.has(previous);
		}
		previous = token;
		code += token;
	}
	read();
	return { names: [...names], calls: [...calls], code };
}

/** Compile `code` on its own; `undefined` when it is not an expression. */
function build(
	names: readonly string[],
	code: string,
): PlainExpr["run"] | undefined {
	try {
		// Same trust boundary as the reference form: template source is code its
		// author wrote.
		const run: PlainExpr["run"] = new Function(
			"$$h",
			`return function (${names.join(", ")}) { return (${code}\n); };`,
		)();
		return run;
	} catch (cause) {
		// Not an expression: the reference form reports it.
		if (cause instanceof SyntaxError) return undefined;
		throw cause;
	}
}

/**
 * Read an expression for `compileNodes`, which also takes direct calls. A name
 * in `$$` would meet the generated code's own.
 */
export function scanPlainExpr(source: string): ScannedExpr | undefined {
	const scanned = scan(source);
	if (
		scanned === undefined ||
		[...scanned.names, ...scanned.calls].some((name) => name.startsWith("$$"))
	) {
		return undefined;
	}
	return build(scanned.names, scanned.code) === undefined ? undefined : scanned;
}

/** Compile `source`, or `undefined` when the reference form has to. */
export function compilePlainExpr(source: string): PlainExpr | undefined {
	const scanned = scan(source);
	// A direct call needs its `this`, and a missing helper is reported by name.
	if (scanned === undefined || scanned.calls.length > 0) return undefined;
	const run = build(scanned.names, source);
	return run === undefined ? undefined : { names: scanned.names, run };
}
