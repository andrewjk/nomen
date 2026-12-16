/**
 * `Task.race`, shared by the C and aarch64 runtimes (both spliced into their
 * POOL_HEADER texts).
 *
 * A race is a future no task runs: it finishes when its first input does.
 * Each input lists the race among its completion listeners; the first input
 * to complete moves its result into the race's slot, cancels the other
 * inputs and completes the race. The race holds the inputs' handle
 * references (their `Task` handles were moved in), and each listener holds a
 * reference on the race, so neither is freed while the other can still
 * reach it. The inputs stay tracked by their own `async` block, which joins
 * them as usual.
 */

/** The listener type and the notify prototype: spliced after `struct nomen_future`. */
export function race_runtime_decls(): string {
	return `// Task.race: an input's completion listener (see __nomen_race_add).
struct nomen_race_link {
	struct nomen_future *race;
	struct nomen_race_link *next;
};
static void __nomen_race_notify(struct nomen_future *race, struct nomen_future *input);
`;
}

/**
 * The race functions: spliced after `__nomen_future_cancel`. `linkage` is
 * empty where raw asm calls them (aarch64), `static ` otherwise.
 */
export function race_runtime(linkage: string): string {
	return `// Task.race: a future that finishes with the first of count inputs, each
// result size bytes (fat when it is a string); Task.any with \`any\`.
${linkage}struct nomen_future *__nomen_race_new(long long count, long long size, int fat, int any) {
	struct nomen_future *r = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));
	pthread_mutex_init(&r->mu, NULL);
	pthread_cond_init(&r->cv, NULL);
	r->cancel_flag = __nomen_cancel_cell_new();
	r->result_slot = calloc(1, size < 16 ? 16 : (size_t)size);
	r->slot_fat = fat;
	r->name = "Task.race";
	r->refs = 1;
	r->race_inputs = (struct nomen_future **)calloc(count > 0 ? (size_t)count : 1, sizeof(struct nomen_future *));
	r->race_cap = (int)count;
	r->race_size = size;
	r->race_any = any;
	// Nothing to wait for: finished at once, with the zero value.
	if (count <= 0) __nomen_future_complete(r);
	return r;
}
// Task.race's handle: a new race future written into a Task's three fields.
// \`any\` (Task.any, Result inputs): a failed input wins only if it finishes last.
${linkage}void __nomen_race_start(unsigned long long *slot, unsigned long long *cancel, unsigned long long *future, long long count, long long size, int fat, int any) {
	struct nomen_future *r = __nomen_race_new(count, size, fat, any);
	*slot = (unsigned long long)r->result_slot;
	*cancel = (unsigned long long)r->cancel_flag;
	*future = (unsigned long long)r;
}
// Add an input. The race takes over the reference the input's handle held.
// Added after the race was already won, the input is cancelled at once.
${linkage}void __nomen_race_add(struct nomen_future *r, struct nomen_future *in) {
	if (!r || !in) return;
	pthread_mutex_lock(&r->mu);
	int won = r->race_won;
	if (r->race_count < r->race_cap) r->race_inputs[r->race_count++] = in;
	// The inputs share one result type: the race frees an unread result as
	// they would.
	if (!r->slot_free) r->slot_free = in->slot_free;
	r->refs++; // the listener's reference
	pthread_mutex_unlock(&r->mu);
	pthread_mutex_lock(&in->mu);
	int done = in->done;
	if (!done) {
		struct nomen_race_link *l = (struct nomen_race_link *)malloc(sizeof(struct nomen_race_link));
		l->race = r;
		l->next = in->race_listeners;
		in->race_listeners = l;
	}
	pthread_mutex_unlock(&in->mu);
	if (done) {
		__nomen_race_notify(r, in);
	} else if (won) {
		__nomen_future_cancel(in);
	}
}
// An input finished: the first one wins. Its result moves into the race's
// slot (its own cell is zeroed, so neither its release nor an unread-error
// check sees it again), the other inputs are cancelled, and the race
// completes. Under Task.any a failed input (a Result's \`fail\`, tag 1) wins
// only as the last to finish; an earlier one keeps its result, which its own
// release frees. Drops the listener's reference either way.
static void __nomen_race_notify(struct nomen_future *r, struct nomen_future *in) {
	pthread_mutex_lock(&r->mu);
	r->race_finished++;
	int failed = r->race_any && in->result_slot && *(int *)in->result_slot == 1;
	int first = !r->race_won && (!failed || r->race_finished >= r->race_cap);
	if (first) r->race_won = 1;
	int n = r->race_count;
	pthread_mutex_unlock(&r->mu);
	if (first) {
		if (in->result_slot && r->result_slot && r->race_size > 0) {
			memcpy(r->result_slot, in->result_slot, (size_t)r->race_size);
			memset(in->result_slot, 0, (size_t)r->race_size);
		}
		for (int i = 0; i < n; i++) {
			if (r->race_inputs[i] != in) __nomen_future_cancel(r->race_inputs[i]);
		}
		__nomen_future_complete(r);
	}
	__nomen_future_release(r);
}
`;
}

/** __nomen_future_complete's listener walk: after the future is marked done. */
export const RACE_COMPLETE_NOTIFY = `	while (listeners) {
		struct nomen_race_link *next = listeners->next;
		__nomen_race_notify(listeners->race, f);
		free(listeners);
		listeners = next;
	}
`;

/** __nomen_future_cancel's tail: cancelling a race cancels its inputs. */
export const RACE_CANCEL_INPUTS = `	if (f->race_inputs) {
		pthread_mutex_lock(&f->mu);
		int n = f->race_count;
		pthread_mutex_unlock(&f->mu);
		for (int i = 0; i < n; i++) __nomen_future_cancel(f->race_inputs[i]);
	}
`;

/** __nomen_future_release's last-reference tail: a race drops its inputs. */
export const RACE_RELEASE_INPUTS = `		if (f->race_inputs) {
			for (int i = 0; i < f->race_count; i++) __nomen_future_release(f->race_inputs[i]);
			free(f->race_inputs);
		}
`;

/** The race fields, appended to `struct nomen_future`. */
export const RACE_FUTURE_FIELDS = `	// Task.race (see race_runtime.ts): races listening for this future's
	// completion, and for a race future its inputs, how many, whether one
	// has finished, and the result size.
	struct nomen_race_link *race_listeners;
	struct nomen_future **race_inputs;
	int race_cap;
	int race_count;
	int race_won;
	int race_any;
	int race_finished;
	long long race_size;
`;
