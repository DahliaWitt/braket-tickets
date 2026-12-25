import type {OptimisticLocalStore, OptimisticUpdate} from 'convex/browser';
import {getFunctionName, type FunctionReference} from 'convex/server';
import type {Value} from 'convex/values';

type AnyQuery = FunctionReference<'query'>;
type AnyOptimisticUpdate = OptimisticUpdate<Record<string, Value>>;
interface QueryEntry {
  name: string;
  args: Record<string, Value>;
  value: unknown;
}

/**
 * Query results plus pending optimistic updates, behaving like ConvexClient:
 * every pending update replays over the server values in call order, and stops
 * applying once its mutation settles. A mutation that succeeds leaves its
 * result in the server values, because the real client resolves the call only
 * after the new query results arrive.
 */
export class OptimisticConvexStore {
  private server = new Map<string, QueryEntry>();
  private pending: {update: AnyOptimisticUpdate; args: QueryEntry['args']}[] =
    [];
  private readonly listeners = new Set<{
    key: string;
    last: unknown;
    onData: (value: unknown) => void;
  }>();

  /** Set a query's server value and push it to its subscribers. */
  setServerValue(query: unknown, args: unknown, value: unknown): void {
    const entry = toEntry(query, args, value);
    this.server.set(toKey(entry), entry);
    this.emit();
  }

  /** Subscribe like `onUpdate`: the first value arrives after it returns. */
  subscribe(
    query: unknown,
    args: unknown,
    onData: (value: unknown) => void,
  ): () => void {
    const listener = {
      key: toKey(toEntry(query, args, undefined)),
      last: undefined as unknown,
      onData,
    };
    this.listeners.add(listener);
    queueMicrotask(() => this.emit());
    return () => this.listeners.delete(listener);
  }

  /** Run a mutation with the options `injectMutation` passes to the client. */
  async mutate(
    run: () => unknown,
    args: unknown,
    options?: {optimisticUpdate?: AnyOptimisticUpdate},
  ): Promise<unknown> {
    if (!options?.optimisticUpdate) return run();
    const layer = {
      update: options.optimisticUpdate,
      args: args as QueryEntry['args'],
    };
    this.pending.push(layer);
    this.emit();
    try {
      const result = await run();
      this.server = this.replay(this.server, [layer]);
      return result;
    } finally {
      this.pending = this.pending.filter((other) => other !== layer);
      this.emit();
    }
  }

  private replay(
    base: Map<string, QueryEntry>,
    layers: typeof this.pending,
  ): Map<string, QueryEntry> {
    const results = new Map(base);
    const localStore = {
      getQuery: (query: AnyQuery, args: unknown) =>
        results.get(toKey(toEntry(query, args, undefined)))?.value,
      getAllQueries: (query: AnyQuery) =>
        [...results.values()].filter(
          (entry) => entry.name === getFunctionName(query),
        ),
      setQuery: (query: AnyQuery, args: unknown, value: unknown) => {
        const entry = toEntry(query, args, value);
        results.set(toKey(entry), entry);
      },
    } as unknown as OptimisticLocalStore;
    for (const {update, args} of layers) update(localStore, args);
    return results;
  }

  private emit(): void {
    const results = this.replay(this.server, this.pending);
    for (const listener of this.listeners) {
      const entry = results.get(listener.key);
      if (!entry || entry.value === listener.last) continue;
      listener.last = entry.value;
      listener.onData(entry.value);
    }
  }
}

function toEntry(query: unknown, args: unknown, value: unknown): QueryEntry {
  return {
    name: getFunctionName(query as AnyQuery),
    args: args as QueryEntry['args'],
    value,
  };
}

function toKey({name, args}: QueryEntry): string {
  return `${name}:${JSON.stringify(args)}`;
}
