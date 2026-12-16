import { describe, expect, it } from 'vitest';
import { checkRequest, RequestLog, SeenIds, validId, type BridgeRequest } from '../src/data/apiTypes';

const NOW = Date.parse('2026-12-15T18:40:00.000Z');
const ID = '0f3c9a1be2d44c67a8f05b6d7e8f9012';

function req(over: Partial<BridgeRequest> = {}): unknown {
	return {
		protocol: 1,
		id: ID,
		vaultPath: '/vault',
		startBy: '2026-12-15T18:40:05.000Z',
		readOnly: false,
		method: 'status',
		device: 'iPhone',
		params: {},
		...over,
	};
}
const ctx = (seen = false) => ({ vaultPath: '/vault', now: NOW, seen: () => seen });

describe('checkRequest', () => {
	it('accepts a good request', () => {
		const r = checkRequest(req(), ctx());
		expect(r.ok).toBe(true);
	});
	it('rejects a bad id, protocol and a reused id', () => {
		for (const bad of [req({ id: 'ABC' }), req({ id: ID.toUpperCase() }), req({ id: `${ID}0` }), req({ protocol: 2 })]) {
			const r = checkRequest(bad, ctx());
			expect(r.ok).toBe(false);
		}
		const reused = checkRequest(req(), ctx(true));
		expect(reused.ok).toBe(false);
	});
	it('refuses a wrong vault so a wrong vault= match changes nothing', () => {
		const r = checkRequest(req({ vaultPath: '/other' }), ctx());
		expect(r.ok === false && r.error.code).toBe('obsidian_unavailable');
		expect(r.ok === false && r.error.message).toContain('Nothing was changed');
	});
	it('refuses a request after startBy', () => {
		const r = checkRequest(req(), { ...ctx(), now: NOW + 6000 });
		expect(r.ok === false && r.error.code).toBe('obsidian_unavailable');
		expect(checkRequest(req({ startBy: 'garbage' }), ctx()).ok).toBe(false);
	});
	it('refuses writes when readOnly, but not reads', () => {
		const w = checkRequest(req({ readOnly: true, method: 'tasks.complete' }), ctx());
		expect(w.ok === false && w.error.code).toBe('read_only');
		expect(checkRequest(req({ readOnly: true, method: 'snapshot' }), ctx()).ok).toBe(true);
	});
	it('rejects non-objects', () => {
		expect(checkRequest(null, ctx()).ok).toBe(false);
		expect(checkRequest('x', ctx()).ok).toBe(false);
	});
});

describe('RequestLog', () => {
	it('reports running, finished and never_ran', () => {
		const log = new RequestLog(3);
		expect(log.state(ID).state).toBe('never_ran');
		log.start(ID);
		expect(log.state(ID).state).toBe('running');
		log.finish(ID, { protocol: 1, id: ID, instance: 'i', ok: true });
		expect(log.state(ID).state).toBe('finished');
	});
	it('keeps only the last N', () => {
		const log = new RequestLog(2);
		for (const id of ['a', 'b', 'c']) log.start(id);
		expect(log.has('a')).toBe(false);
		expect(log.has('c')).toBe(true);
	});
	it('never answers never_ran once any id has been forgotten', () => {
		const log = new RequestLog(2);
		expect(log.state('x').state).toBe('never_ran');
		for (const id of ['a', 'b', 'c']) log.start(id);
		expect(log.state('a').state).toBe('unknown'); // forgotten
		expect(log.state('zzz').state).toBe('unknown'); // could be any forgotten one
		expect(log.state('c').state).toBe('running');
	});
	it('SeenIds remembers a bounded number', () => {
		const seen = new SeenIds(2);
		seen.add('a');
		seen.add('b');
		seen.add('c');
		expect(seen.has('a')).toBe(false);
		expect(seen.has('c')).toBe(true);
	});
	it('validId', () => {
		expect(validId(ID)).toBe(true);
		expect(validId('x')).toBe(false);
		expect(validId(5)).toBe(false);
	});
});
