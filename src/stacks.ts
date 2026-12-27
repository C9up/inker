import { randomUUID } from "node:crypto";
import * as errors from "./errors.js";
import { InkerError, type InkerErrorPosition } from "./inkerError.js";

/**
 * Named output stacks — the store behind `@stack`, `@pushTo` and `@pushOnceTo`
 * (Edge parity). `@stack('scripts')` writes an opaque placeholder into the
 * output and registers the name; every `@pushTo('scripts')` appends its rendered
 * body to that name's bucket. Once the whole template (body, sections and
 * layout) has rendered, `fillPlaceholders` swaps each placeholder for its
 * bucket's contents.
 *
 * Pushing before the stack exists is legitimate and common: a partial rendered
 * early pushes a `<script>` that the layout's `@stack` — rendered last — picks
 * up. That is why filling is a final pass and not an inline substitution.
 */
/** Join a stack name and a source id into one set key. Every producer must
 * use this: `hasSource` and `pushOnceTo` once joined differently, so the
 * lookup never matched and a repeat body was rendered before being dropped.
 */
function sourceKey(name: string, sourceId: string): string {
	return `${name}\u0000${sourceId}`;
}

/** Every render makes one, few use it: each store is created when first written. */
export class Stacks {
	/** Accumulated content per stack name, in push order. */
	#contents: Map<string, string[]> | undefined;
	/** Placeholder token per created stack name. */
	#placeholders: Map<string, string> | undefined;
	/** `name` + `sourceId` pairs already pushed, for the `once` variants. */
	#sources: Set<string> | undefined;
	/**
	 * Per-instance random prefix. Placeholders are substituted by value in the
	 * final HTML, so a guessable token would let a rendered data value forge one
	 * and capture a stack's contents. A UUID per render makes that unforgeable.
	 * Drawn at the first `create`: most renders declare no stack.
	 */
	#salt: string | undefined;

	#bucket(name: string): string[] {
		this.#contents ??= new Map();
		let bucket = this.#contents.get(name);
		if (bucket === undefined) {
			bucket = [];
			this.#contents.set(name, bucket);
		}
		return bucket;
	}

	/**
	 * Create a stack placeholder and return the token to emit. Two `@stack` tags
	 * with the same name are an authoring mistake — the second would silently
	 * never be filled — so it throws rather than degrading. Given `position`
	 * (the second tag's, as the render passes it), the error is an
	 * `InkerError` at that place; without one it is `errors.E_INKER_INVALID_EXPRESSION`,
	 * where Edge throws a plain `Error`.
	 */
	create(name: string, position?: InkerErrorPosition): string {
		this.#placeholders ??= new Map();
		if (this.#placeholders.has(name)) {
			const message = `@stack('${name}') is declared twice — a stack can only be output once per render`;
			if (position === undefined) {
				throw new errors.E_INKER_INVALID_EXPRESSION([message]);
			}
			throw new InkerError(message, "E_INKER_INVALID_EXPRESSION", position);
		}
		this.#salt ??= randomUUID();
		const token = `<!--inker-stack:${this.#salt}:${name}-->`;
		this.#placeholders.set(name, token);
		return token;
	}

	/** Append content to a stack. The stack need not exist yet. */
	pushTo(name: string, contents: string): this {
		this.#bucket(name).push(contents);
		return this;
	}

	/** Prepend content to a stack. */
	pushToTop(name: string, contents: string): this {
		this.#bucket(name).unshift(contents);
		return this;
	}

	/**
	 * Whether `sourceId` has already pushed to `name`. Lets a caller skip
	 * RENDERING a `@pushOnceTo` body it would only discard.
	 */
	hasSource(name: string, sourceId: string): boolean {
		return this.#sources?.has(sourceKey(name, sourceId)) === true;
	}

	/** Append content once per source; later pushes from the same site are dropped. */
	pushOnceTo(name: string, sourceId: string, contents: string): this {
		const key = sourceKey(name, sourceId);
		this.#sources ??= new Set();
		if (this.#sources.has(key)) return this;
		this.#sources.add(key);
		return this.pushTo(name, contents);
	}

	/** Prepend content once per source. */
	pushOnceToTop(name: string, sourceId: string, contents: string): this {
		const key = sourceKey(name, sourceId);
		this.#sources ??= new Set();
		if (this.#sources.has(key)) return this;
		this.#sources.add(key);
		return this.pushToTop(name, contents);
	}

	/** Replace every placeholder in `contents` with its stack's content. */
	fillPlaceholders(contents: string): string {
		if (this.#placeholders === undefined) return contents;
		let out = contents;
		for (const [name, token] of this.#placeholders) {
			// One line per pushed source, as Edge joins them.
			out = out.split(token).join((this.#contents?.get(name) ?? []).join("\n"));
		}
		return out;
	}
}
