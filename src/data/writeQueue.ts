// One queue for every vault write, so a write from the UI and one from the API
// can never overlap.

export class WriteQueue {
	private tail: Promise<unknown> = Promise.resolve();

	/** Runs `work` after everything queued before it. A failure does not stop the queue. */
	run<T>(work: () => Promise<T>): Promise<T> {
		const next = this.tail.then(work, work);
		this.tail = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
}
