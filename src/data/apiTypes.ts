// Types and checks for the API bridge (see the backend spec). Pure: no
// Obsidian, Node or Svelte, so it can be unit tested.

export const PROTOCOL = 1;

/** Methods that only read. Anything else is a write and is refused when the request says readOnly. */
export const READ_METHODS: ReadonlySet<string> = new Set([
	'status',
	'snapshot',
	'changes.list',
	'perspectives.preview',
	'requests.state',
	'lists.headings',
	'ui.open',
]);

export type ApiErrorCode =
	| 'bad_request'
	| 'read_only'
	| 'not_found'
	| 'conflict'
	| 'has_children'
	| 'has_dependents'
	| 'project_exists'
	| 'undo_expired'
	| 'outcome_unknown'
	| 'perspective_changed'
	| 'invalid_task'
	| 'invalid_query'
	| 'invalid_project'
	| 'project_creation_not_ready'
	| 'project_setup_failed'
	| 'obsidian_unavailable'
	| 'internal';

export interface ApiErrorBody {
	code: ApiErrorCode;
	message: string;
	retryable: boolean;
	details: unknown;
}

/** A failure with a code the app can show. Thrown by API methods. */
export class ApiError extends Error {
	constructor(
		readonly code: ApiErrorCode,
		message: string,
		readonly details: unknown = null,
	) {
		super(message);
	}

	body(): ApiErrorBody {
		return { code: this.code, message: this.message, retryable: this.code === 'obsidian_unavailable', details: this.details };
	}
}

export interface BridgeRequest {
	protocol: number;
	id: string;
	vaultPath: string;
	startBy: string;
	readOnly: boolean;
	method: string;
	device: string;
	params: unknown;
}

export interface BridgeResponse {
	protocol: number;
	id: string;
	instance: string;
	ok: boolean;
	result?: unknown;
	error?: ApiErrorBody;
}

const ID_PATTERN = /^[0-9a-f]{32}$/;
export const validId = (id: unknown): id is string => typeof id === 'string' && ID_PATTERN.test(id);

export interface RequestContext {
	/** The open vault's real path (symlinks resolved). */
	vaultPath: string;
	/** Epoch milliseconds. */
	now: number;
	/** Whether this ID already ran in this session. */
	seen: (id: string) => boolean;
}

/**
 * Checks a request file before anything runs: ID, protocol, vault, start time and
 * read-only. Returns the request or the error to answer with.
 */
export function checkRequest(raw: unknown, ctx: RequestContext): { ok: true; request: BridgeRequest } | { ok: false; error: ApiError } {
	const r = raw as Partial<BridgeRequest> | null;
	if (!r || typeof r !== 'object') return fail('bad_request', 'The request is not a JSON object.');
	if (r.protocol !== PROTOCOL) return fail('bad_request', `Unsupported protocol ${String(r.protocol)}.`);
	if (!validId(r.id)) return fail('bad_request', 'The request id is not valid.');
	if (ctx.seen(r.id)) return fail('bad_request', 'This request id has already been used.');
	if (typeof r.method !== 'string' || r.method === '') return fail('bad_request', 'The request has no method.');
	if (typeof r.vaultPath !== 'string' || r.vaultPath !== ctx.vaultPath) {
		// Stops a wrong `vault=` match from changing the wrong notes.
		return fail('obsidian_unavailable', 'The open vault is not the one this server is set up for. Nothing was changed.');
	}
	const startBy = typeof r.startBy === 'string' ? Date.parse(r.startBy) : NaN;
	if (Number.isNaN(startBy)) return fail('bad_request', 'The request has no valid startBy time.');
	if (ctx.now > startBy) return fail('obsidian_unavailable', 'The request arrived too late to start. Nothing was changed.');
	if (r.readOnly === true && !READ_METHODS.has(r.method)) {
		return fail('read_only', 'Writes are turned off on this server. Nothing was changed.');
	}
	return {
		ok: true,
		request: {
			protocol: PROTOCOL,
			id: r.id,
			vaultPath: r.vaultPath,
			startBy: r.startBy as string,
			readOnly: r.readOnly === true,
			method: r.method,
			device: typeof r.device === 'string' ? r.device : '',
			params: r.params ?? {},
		},
	};
}

function fail(code: ApiErrorCode, message: string): { ok: false; error: ApiError } {
	return { ok: false, error: new ApiError(code, message) };
}

/**
 * The last N write outcomes, so Go can ask what became of a request it lost track of.
 * Once any ID has been forgotten, an unknown ID is answered `unknown`, never `never_ran`:
 * it might be one of the forgotten ones, and Go must not run it again.
 */
export class RequestLog {
	private readonly entries = new Map<string, { state: 'running' | 'finished'; response?: BridgeResponse }>();
	private evicted = false;
	constructor(private readonly limit = 1000) {}

	has(id: string): boolean {
		return this.entries.has(id);
	}

	start(id: string): void {
		this.entries.set(id, { state: 'running' });
		while (this.entries.size > this.limit) {
			const oldest = this.entries.keys().next().value as string;
			this.entries.delete(oldest);
			this.evicted = true;
		}
	}

	finish(id: string, response: BridgeResponse): void {
		if (this.entries.has(id)) this.entries.set(id, { state: 'finished', response });
	}

	/** `running`, `finished` (with the stored response), `never_ran`, or `unknown` once IDs have been forgotten. */
	state(id: string): { state: 'running' | 'finished' | 'never_ran' | 'unknown'; response?: BridgeResponse } {
		return this.entries.get(id) ?? { state: this.evicted ? 'unknown' : 'never_ran' };
	}
}

/** Remembers recently used request IDs so none runs twice, without keeping their results. */
export class SeenIds {
	private readonly ids = new Set<string>();
	constructor(private readonly limit = 20_000) {}

	has(id: string): boolean {
		return this.ids.has(id);
	}

	add(id: string): void {
		this.ids.add(id);
		if (this.ids.size > this.limit) this.ids.delete(this.ids.values().next().value as string);
	}
}
