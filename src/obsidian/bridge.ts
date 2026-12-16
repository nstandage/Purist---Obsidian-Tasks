// The file exchange with the Go server (desktop only). The Obsidian CLI `eval`
// only rings this doorbell: requests and responses travel in files in a spool
// folder outside the vault, and nothing is returned from `run`.
//
//   void app.plugins.plugins.purist.bridge.run("<spool folder, base64url>","<id>")

import { FileSystemAdapter, Platform, type App } from 'obsidian';
import {
	ApiError,
	checkRequest,
	PROTOCOL,
	READ_METHODS,
	RequestLog,
	SeenIds,
	validId,
	type BridgeRequest,
	type BridgeResponse,
} from '../data/apiTypes';
import type { PuristApi } from './api';

// Node modules are loaded only here, after checking for the desktop app: Purist
// must still load on iPhone.
interface NodeFs {
	readFileSync(path: string, encoding: 'utf8'): string;
	writeFileSync(path: string, data: string, options: { mode: number }): void;
	renameSync(from: string, to: string): void;
	realpathSync(path: string): string;
	statSync(path: string): { isDirectory(): boolean; mode: number };
}
declare const require: (name: string) => unknown;

function nodeFs(): NodeFs {
	return require('fs') as NodeFs;
}

export class Bridge {
	/** Changes every time Purist loads, so Go can tell when Obsidian restarted. */
	readonly instance = crypto.randomUUID();
	/** Only writes: reads are not worth remembering and would push writes out. */
	private readonly log = new RequestLog(1000);
	private readonly seen = new SeenIds();
	private vaultPath: string | null = null;

	constructor(
		private readonly app: App,
		private readonly api: () => PuristApi,
	) {}

	/** Called by the CLI. The returned promise is not used: the answer is a file. */
	async run(spoolB64: string, id: string): Promise<void> {
		if (!Platform.isDesktopApp) return;
		let dir: string;
		try {
			const b64 = spoolB64.replace(/-/g, '+').replace(/_/g, '/');
			const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
			dir = new TextDecoder().decode(bytes);
		} catch {
			return;
		}
		if (!validId(id) || !this.spoolOk(dir)) return;
		const fs = nodeFs();
		const file = (kind: string) => `${dir}/${id}.${kind}.json`;
		const write = (kind: string, value: unknown) => {
			const tmp = `${file(kind)}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
			fs.renameSync(tmp, file(kind));
		};
		const respond = (response: Omit<BridgeResponse, 'protocol' | 'id' | 'instance'>) => {
			const full: BridgeResponse = { protocol: PROTOCOL, id, instance: this.instance, ...response };
			this.log.finish(id, full);
			write('response', full);
		};
		const method = (raw: unknown): string => String((raw as { method?: unknown } | null)?.method ?? '');

		let raw: unknown;
		try {
			raw = JSON.parse(fs.readFileSync(file('request'), 'utf8'));
		} catch {
			return; // no readable request: Go will report that it never started
		}
		const checked = checkRequest(raw, {
			vaultPath: this.realVaultPath(),
			now: Date.now(),
			seen: (id) => this.seen.has(id),
		});
		if (!checked.ok) {
			// Refused before starting: answer without a started file.
			if (!READ_METHODS.has(method(raw)) && !this.log.has(id)) this.log.start(id);
			this.seen.add(id);
			respond({ ok: false, error: checked.error.body() });
			return;
		}
		const request = checked.request;
		this.seen.add(id);
		if (!READ_METHODS.has(request.method)) this.log.start(id);
		write('started', { protocol: PROTOCOL, id, instance: this.instance });
		try {
			respond({ ok: true, result: await this.dispatch(request) });
		} catch (error) {
			respond({ ok: false, error: toApiError(error).body() });
		}
	}

	private async dispatch(request: BridgeRequest): Promise<unknown> {
		if (request.method === 'requests.state') {
			const asked = (request.params as { id?: unknown } | null)?.id;
			if (!validId(asked)) throw new ApiError('bad_request', 'requests.state needs a valid id.');
			return { ...this.log.state(asked), instance: this.instance };
		}
		if (!READ_METHODS.has(request.method)) {
			throw new ApiError('internal', `The method ${request.method} is not available in this version of Purist.`);
		}
		return this.api().call(request.method, request.params);
	}

	private realVaultPath(): string {
		if (this.vaultPath === null) {
			const adapter = this.app.vault.adapter;
			const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : '';
			this.vaultPath = base ? nodeFs().realpathSync(base) : '';
		}
		return this.vaultPath;
	}

	/** The spool folder must be an absolute folder, and must not be inside the vault. */
	private spoolOk(dir: string): boolean {
		try {
			if (!dir.startsWith('/')) return false;
			const fs = nodeFs();
			const real = fs.realpathSync(dir);
			if (!fs.statSync(real).isDirectory()) return false;
			const vault = this.realVaultPath();
			return vault !== '' && real !== vault && !real.startsWith(`${vault}/`);
		} catch {
			return false;
		}
	}
}

function toApiError(error: unknown): ApiError {
	if (error instanceof ApiError) return error;
	console.error('Purist bridge: unexpected error', error);
	return new ApiError('internal', 'Purist hit an unexpected error. Check the change before trying again.');
}
