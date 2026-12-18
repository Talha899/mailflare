/**
 * The Queue producer API with an in-process consumer. Delivery order and the
 * retry policy match wrangler.jsonc (three retries, ten seconds apart on
 * failure). Jobs live in memory: inbound mail is already on disk before it is
 * enqueued, so a restart at worst leaves a message unprocessed in the blob
 * store, never lost.
 */
export type QueueConsumer = (body: unknown) => Promise<void>;

type Pending = { body: unknown; attempts: number };

export class InProcessQueue {
	private consumer: QueueConsumer | null = null;
	private readonly maxRetries: number;
	private readonly concurrency: number;
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	/** Jobs whose delay has passed, waiting for a free slot. */
	private readonly ready: Pending[] = [];
	private running = 0;

	constructor(readonly name: string, options?: { maxRetries?: number; concurrency?: number }) {
		this.maxRetries = options?.maxRetries ?? 3;
		// A bounded number of jobs at once: one large message to many recipients
		// (easy with a catch-all) must not parse dozens of copies in parallel.
		this.concurrency = Math.max(1, options?.concurrency ?? Number(process.env.QUEUE_CONCURRENCY ?? 4));
	}

	setConsumer(consumer: QueueConsumer) {
		this.consumer = consumer;
	}

	async send(body: unknown, options?: { delaySeconds?: number }) {
		this.schedule({ body, attempts: 0 }, (options?.delaySeconds ?? 0) * 1000);
	}

	async sendBatch(messages: Iterable<{ body: unknown; delaySeconds?: number }>) {
		for (const message of messages) await this.send(message.body, { delaySeconds: message.delaySeconds });
	}

	async metrics() {
		return { backlogCount: this.timers.size + this.ready.length + this.running };
	}

	private schedule(pending: Pending, delayMs: number) {
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			this.ready.push(pending);
			this.pump();
		}, delayMs);
		this.timers.add(timer);
	}

	private pump() {
		while (this.running < this.concurrency && this.ready.length) {
			const pending = this.ready.shift()!;
			this.running += 1;
			void this.deliver(pending).finally(() => {
				this.running -= 1;
				this.pump();
			});
		}
	}

	private async deliver(pending: Pending) {
		if (!this.consumer) {
			this.schedule(pending, 1000);
			return;
		}
		try {
			await this.consumer(pending.body);
		} catch (error) {
			console.error(`Queue ${this.name}: job failed`, error);
			if (pending.attempts < this.maxRetries) this.schedule({ body: pending.body, attempts: pending.attempts + 1 }, 10_000);
			else console.error(`Queue ${this.name}: giving up after ${this.maxRetries} retries`, pending.body);
		}
	}

	stop() {
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		this.ready.length = 0;
	}
}

export function openQueue<T>(name: string): Queue<T> & InProcessQueue {
	return new InProcessQueue(name) as unknown as Queue<T> & InProcessQueue;
}
