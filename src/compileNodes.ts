/**
 * Compiles a parsed node list to one JavaScript generator.
 *
 * The walker in `renderNode.ts` stays the reference: it decides what a node
 * means, it renders a list the first time, and it renders every node this file
 * does not know. What is compiled here is the bulk of a page: text,
 * interpolations, `@if`, `@each` and `@let`, over expressions whose names can
 * be read off their text (`scanPlainExpr`).
 *
 * One flat generator suspends only when a value turns out to be a promise, so
 * the synchronous and the awaiting render still share one form.
 *
 * Loop bindings become JavaScript variables when everything in the loop is
 * compiled. Otherwise they stay on a scope object, where the walker, the
 * reference form of an expression and `@assign` expect them.
 */
import { type ScannedExpr, scanPlainExpr } from "./plainExpr.js";
import type { InkerNodeJson, NodeRenderContext } from "./renderNode.js";

/** What the generated code calls back into. */
export interface CompileRuntime {
	readonly escape: (text: string) => string;
	/** An interpolated value that is neither a string nor a number. */
	readonly text: (value: unknown, node: InkerNodeJson) => string;
	readonly isThenable: (value: unknown) => boolean;
	/** A name found in no render scope. */
	readonly outer: (name: string, helpers: object) => unknown;
	/** The reference form of an expression. */
	readonly evaluate: (
		source: string,
		scope: object,
		helpers: object,
	) => unknown;
	readonly child: (parent: object, bindings: Record<string, unknown>) => object;
	readonly destructure: (
		node: InkerNodeJson,
		scope: object,
		helpers: object,
	) => Record<string, unknown>;
	/** What a loop runs over, copied first: an array's values, or
	 * `[value, key]` pairs for anything else. */
	readonly entries: (
		iterable: unknown,
		node: InkerNodeJson,
	) => readonly unknown[];
	/** Render one node with the walker. */
	readonly walk: (
		node: InkerNodeJson,
		scope: object,
		helpers: Record<string, unknown>,
		ctx: NodeRenderContext,
		out: string[],
	) => Generator<PromiseLike<unknown>, void, unknown>;
	/** The error to raise for `cause`; `evaluating` when an expression threw it. */
	readonly fail: (
		cause: unknown,
		evaluating: boolean,
		node: InkerNodeJson,
		scope: object,
		locals: readonly string[],
		helpers: object,
		ctx: NodeRenderContext,
	) => unknown;
}

export type CompiledNodes = (
	data: object,
	helpers: Record<string, unknown>,
	ctx: NodeRenderContext,
	out: string[],
) => Generator<PromiseLike<unknown>, void, unknown>;

type EachNode = Extract<InkerNodeJson, { type: "Each" }>;

/** Where a node's names live while its code is generated. */
interface Env {
	/** Index of the scope object in force (`$$s0`, `$$s1`…). */
	readonly scope: number;
	/** Loop and `@let` bindings held in JavaScript variables. */
	readonly locals: ReadonlySet<string>;
	/** Inside a loop whose bindings are variables: nothing may need the scope. */
	readonly virtual: boolean;
}

/** A site an error can come from. */
interface Site {
	readonly node: InkerNodeJson;
	readonly scope: number;
	readonly locals: readonly string[];
}

const LOCAL_NAME_RE = /^(?!\$\$)[A-Za-z_$][\w$]*$/;

function bindingNames(node: EachNode): readonly string[] {
	const { binding } = node;
	if ("Single" in binding) return [binding.Single];
	if ("Destructured" in binding) return binding.Destructured;
	return [binding.Indexed.item, binding.Indexed.index];
}

class Compiler {
	readonly sites: Site[] = [];
	readonly #scans = new Map<string, ScannedExpr | undefined>();
	#scopes = 1;
	#ids = 0;

	compile(nodes: readonly InkerNodeJson[]): string {
		const body = this.#list(nodes, 0, {
			scope: 0,
			locals: new Set(),
			virtual: false,
		});
		const scopes = Array.from({ length: this.#scopes }, (_, i) => `$$s${i}`);
		return `
const { escape: $$esc, text: $$text, isThenable: $$then, outer: $$outer, evaluate: $$eval, child: $$child, destructure: $$des, entries: $$entries, walk: $$walk, fail: $$fail } = $$rt;
return function* ($$data, $$h, $$ctx, $$out) {
let $$o = "", $$v, $$p = -1, ${scopes.join(", ")};
$$s0 = $$data;
try {
${body}} catch ($$e) {
const $$at = $$sites[$$p < 0 ? ~$$p : $$p];
throw $$fail($$e, $$p >= 0, $$at.node, [${scopes.join(", ")}][$$at.scope], $$at.locals, $$h, $$ctx);
}
$$out.push($$o);
};`;
	}

	#scan(source: string): ScannedExpr | undefined {
		if (!this.#scans.has(source)) {
			this.#scans.set(source, scanPlainExpr(source));
		}
		return this.#scans.get(source);
	}

	#site(node: InkerNodeJson, env: Env): number {
		this.sites.push({ node, scope: env.scope, locals: [...env.locals] });
		return this.sites.length - 1;
	}

	#list(nodes: readonly InkerNodeJson[], from: number, env: Env): string {
		let code = "";
		for (let i = from; i < nodes.length; i++) {
			const node = nodes[i];
			if (node === undefined) continue;
			if (node.type === "Let") {
				// The binding reaches the siblings that follow, and only them.
				return (
					code +
					this.#let(node, env, (inner) => this.#list(nodes, i + 1, inner))
				);
			}
			code += this.#node(node, env);
		}
		return code;
	}

	#node(node: Exclude<InkerNodeJson, { type: "Let" }>, env: Env): string {
		switch (node.type) {
			case "Text":
				return `${this.#line(node)}$$o += ${JSON.stringify(node.value)};\n`;
			case "Interpolation": {
				const at = this.#site(node, env);
				const string = node.escape ? "$$esc($$v)" : "$$v";
				return `${this.#line(node)}${this.#value(node.source, at, env)}if (typeof $$v === "string") $$o += ${string};
else if (typeof $$v === "number") $$o += $$v;
else if ($$v !== null && $$v !== undefined) { $$p = ${~at}; if ($$then($$v)) $$v = yield $$v; $$o += $$text($$v, $$sites[${at}].node); }
`;
			}
			case "If": {
				const at = this.#site(node, env);
				const otherwise =
					node.else_nodes === null || node.else_nodes === undefined
						? ""
						: ` else {\n${this.#list(node.else_nodes, 0, env)}}`;
				return `${this.#line(node)}${this.#value(node.condition.source, at, env)}${this.#settle(at)}if ($$v) {\n${this.#list(node.then_nodes, 0, env)}}${otherwise}\n`;
			}
			case "Each":
				return this.#each(node, env);
			default:
				return this.#walked(node, env);
		}
	}

	/** Hand a node to the walker. */
	#walked(node: InkerNodeJson, env: Env): string {
		const at = this.#site(node, env);
		return `$$p = ${~at}; if ($$o !== "") { $$out.push($$o); $$o = ""; }
yield* $$walk($$sites[${at}].node, $$s${env.scope}, $$h, $$ctx, $$out);
`;
	}

	#line(node: InkerNodeJson): string {
		return "line" in node ? `$$h.$lineNumber = ${Number(node.line)};\n` : "";
	}

	/** Suspend on `$$v` when it is a promise. */
	#settle(at: number): string {
		return `if (typeof $$v === "function" || (typeof $$v === "object" && $$v !== null)) { $$p = ${~at}; if ($$then($$v)) $$v = yield $$v; }\n`;
	}

	/** Statements that leave the value of `source` in `$$v`. */
	#value(source: string, at: number, env: Env): string {
		const scope = `$$s${env.scope}`;
		const text = JSON.stringify(source);
		const scan = this.#scan(source);
		if (scan === undefined) {
			return `$$p = ${at};\n$$v = $$eval(${text}, ${scope}, $$h);\n`;
		}
		const names = scan.names
			.filter((name) => !env.locals.has(name))
			.map((name) => {
				const key = JSON.stringify(name);
				return `const ${name} = ${key} in ${scope} ? ${scope}[${key}] : $$outer(${key}, $$h);`;
			});
		// The second pair of parentheses keeps `a), (b` one expression.
		const plain = `{ ${names.join(" ")} $$v = ((${scan.code}\n)); }`;
		if (scan.calls.length === 0) return `$$p = ${at};\n${plain}\n`;
		const frame =
			env.locals.size === 0
				? scope
				: `$$child(${scope}, { ${[...env.locals].join(", ")} })`;
		return `$$p = ${at};\nif (${this.#callable(scan.calls, scope)}) ${plain}\nelse $$v = $$eval(${text}, ${frame}, $$h);\n`;
	}

	/** The called names are helpers, not data: `this` is the helper layer. */
	#callable(calls: readonly string[], scope: string): string {
		return calls
			.map((name) => {
				const key = JSON.stringify(name);
				return `!(${key} in ${scope}) && typeof $$h[${key}] === "function"`;
			})
			.join(" && ");
	}

	#let(
		node: Extract<InkerNodeJson, { type: "Let" }>,
		env: Env,
		rest: (env: Env) => string,
	): string {
		const at = this.#site(node, env);
		const line = node.line === undefined ? "" : this.#line(node);
		if (env.virtual) {
			const locals = new Set(env.locals).add(node.name);
			return `${line}${this.#value(node.source, at, env)}${this.#settle(at)}{ const $$l = $$v; { const ${node.name} = $$l;\n${rest({ ...env, locals })}} }\n`;
		}
		const scope = this.#scopes++;
		const parent = `$$s${env.scope}`;
		const bind = node.destructure
			? `$$p = ${~at};\n$$s${scope} = $$child(${parent}, $$des($$sites[${at}].node, ${parent}, $$h));\n`
			: `${this.#value(node.source, at, env)}${this.#settle(at)}$$s${scope} = $$child(${parent}, { [${JSON.stringify(node.name)}]: $$v });\n`;
		return line + bind + rest({ ...env, scope });
	}

	#each(node: EachNode, env: Env): string {
		const names = bindingNames(node);
		const calls = new Set<string>();
		if (env.virtual || this.#allPlain([node], env.locals, calls)) {
			const loop = this.#loop(node, names, { ...env, virtual: true });
			// A function of the render data is called on the scope object itself:
			// that loop belongs to the walker.
			return env.virtual || calls.size === 0
				? loop
				: `if (${this.#callable([...calls], `$$s${env.scope}`)}) {\n${loop}} else {\n${this.#walked(node, env)}}\n`;
		}
		return this.#loop(node, names, env);
	}

	#loop(node: EachNode, names: readonly string[], env: Env): string {
		const at = this.#site(node, env);
		const id = this.#ids++;
		const [first, second] = names.map((name) =>
			env.virtual ? name : JSON.stringify(name),
		);
		const parent = `$$s${env.scope}`;
		const inner: Env = env.virtual
			? { ...env, locals: new Set([...env.locals, ...names]) }
			: { ...env, scope: this.#scopes++ };
		const bind = (a: string, b?: string): string => {
			const pairs: (readonly [string | undefined, string])[] = [[first, a]];
			if (b !== undefined) pairs.push([second, b]);
			return env.virtual
				? `const ${pairs.map(([name, value]) => `${name} = ${value}`).join(", ")};`
				: `$$s${inner.scope} = $$child(${parent}, { ${pairs.map(([name, value]) => `[${name}]: ${value}`).join(", ")} });`;
		};
		let setup = "";
		let bound: string;
		if ("Single" in node.binding) {
			bound = bind(`$$x${id}`);
		} else if ("Destructured" in node.binding) {
			// Over an array each element is a `[key, value]` pair.
			setup = `const $$d${id} = $$a${id} && Array.isArray($$x${id});`;
			bound = bind(
				`$$d${id} ? $$x${id}[0] : $$k${id}`,
				`$$d${id} ? $$x${id}[1] : $$x${id}`,
			);
		} else {
			bound = bind(`$$x${id}`, `$$k${id}`);
		}
		const otherwise = node.else_nodes
			? `if ($$n${id} === 0) {\n${this.#list(node.else_nodes, 0, env)}}\n`
			: "";
		// `$$t` is a snapshot: the values themselves for an array, `[value, key]`
		// pairs for anything else.
		return `${this.#line(node)}${this.#value(node.iterable_source, at, env)}${this.#settle(at)}{ $$p = ${~at};
const $$a${id} = Array.isArray($$v), $$t${id} = $$entries($$v, $$sites[${at}].node), $$n${id} = $$t${id}.length;
for (let $$i${id} = 0; $$i${id} < $$n${id}; $$i${id}++) {
$$p = ${~at};
const $$x${id} = $$a${id} ? $$t${id}[$$i${id}] : $$t${id}[$$i${id}][0], $$k${id} = $$a${id} ? $$i${id} : $$t${id}[$$i${id}][1];
${setup}
{ ${bound}
${this.#list(node.body_nodes, 0, inner)}} }
${otherwise}}
`;
	}

	/**
	 * Whether the nodes can run with their bindings in variables: only nodes
	 * and expressions this compiler handles, and no call through a binding.
	 * Collects the helpers they call.
	 */
	#allPlain(
		nodes: readonly InkerNodeJson[],
		locals: ReadonlySet<string>,
		calls: Set<string>,
	): boolean {
		const plain = (source: string, names: ReadonlySet<string>): boolean => {
			const scan = this.#scan(source);
			if (scan === undefined) return false;
			for (const name of scan.calls) {
				if (names.has(name)) return false;
				calls.add(name);
			}
			return true;
		};
		let visible = locals;
		for (const node of nodes) {
			switch (node.type) {
				case "Text":
					break;
				case "Interpolation":
					if (!plain(node.source, visible)) return false;
					break;
				case "If":
					if (
						!plain(node.condition.source, visible) ||
						!this.#allPlain(node.then_nodes, visible, calls) ||
						!this.#allPlain(node.else_nodes ?? [], visible, calls)
					) {
						return false;
					}
					break;
				case "Each": {
					const names = bindingNames(node);
					if (
						!names.every((name) => LOCAL_NAME_RE.test(name)) ||
						new Set(names).size !== names.length ||
						!plain(node.iterable_source, visible) ||
						!this.#allPlain(
							node.body_nodes,
							new Set([...visible, ...names]),
							calls,
						) ||
						!this.#allPlain(node.else_nodes ?? [], visible, calls)
					) {
						return false;
					}
					break;
				}
				case "Let":
					if (
						node.destructure ||
						!LOCAL_NAME_RE.test(node.name) ||
						!plain(node.source, visible)
					) {
						return false;
					}
					visible = new Set(visible).add(node.name);
					break;
				default:
					return false;
			}
		}
		return true;
	}
}

/** Compile a node list, or `undefined` when the walker has to render it. */
export function compileNodes(
	nodes: readonly InkerNodeJson[],
	runtime: CompileRuntime,
): CompiledNodes | undefined {
	const compiler = new Compiler();
	const source = compiler.compile(nodes);
	try {
		// Same trust boundary as an expression: a template is code its author
		// wrote. Text goes in as a JSON string and an expression only after it
		// compiled on its own.
		const compiled: CompiledNodes = new Function("$$rt", "$$sites", source)(
			runtime,
			compiler.sites,
		);
		return compiled;
	} catch (cause) {
		// A binding named by a word JavaScript reserves: a property for the
		// walker, not a possible variable.
		if (cause instanceof SyntaxError) return undefined;
		throw cause;
	}
}
