// The dedicated worker processes one operation at a time. Its domain context
// therefore never overlaps another operation; no server-side state is involved.
export class AsyncLocalStorage {
 #value;
 getStore() { return this.#value; }
 run(value, fn) {
  const previous = this.#value;
  this.#value = value;
  try { return Promise.resolve(fn()).finally(() => { this.#value = previous; }); }
  catch (error) { this.#value = previous; throw error; }
 }
}
