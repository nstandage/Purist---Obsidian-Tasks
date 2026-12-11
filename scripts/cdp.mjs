// Drives the isolated test Obsidian instance over the Chrome DevTools Protocol.
//   node scripts/cdp.mjs eval '<js expression>'   (top-level await allowed)
//   node scripts/cdp.mjs file <script.js>
//   node scripts/cdp.mjs shot <out.png>
import { readFileSync, writeFileSync } from 'node:fs';

const PORT = process.env.PURIST_CDP_PORT ?? '9333';

export async function connect() {
	const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
	const page = targets.find((t) => t.type === 'page' && t.url.startsWith('app://'));
	if (!page) throw new Error('No Obsidian page target found');
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = reject;
	});
	let nextId = 0;
	const pending = new Map();
	ws.onmessage = (event) => {
		const msg = JSON.parse(event.data);
		pending.get(msg.id)?.(msg);
		pending.delete(msg.id);
	};
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = ++nextId;
			pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
			ws.send(JSON.stringify({ id, method, params }));
		});
	const evaluate = async (expression) => {
		const res = await send('Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true,
			replMode: true,
		});
		if (res.exceptionDetails) {
			throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		}
		return res.result.value;
	};
	return { send, evaluate, close: () => ws.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [mode, arg] = process.argv.slice(2);
	const cdp = await connect();
	try {
		if (mode === 'shot') {
			const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
			writeFileSync(arg, Buffer.from(data, 'base64'));
			console.log(arg);
		} else {
			const code = mode === 'file' ? `{\n${readFileSync(arg, 'utf8')}\n}` : arg;
			console.log(JSON.stringify(await cdp.evaluate(code), null, 2));
		}
	} finally {
		cdp.close();
	}
}
