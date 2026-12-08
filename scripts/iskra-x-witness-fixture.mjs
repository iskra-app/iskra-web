import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

export const wire = (value) => new TextEncoder().encode(JSON.stringify(value));

/** Supplies actual Rust-signed replies and keeps the synthetic signing keys in the child. */
export async function openWitnessFixture(executable) {
  const child = spawn(resolve(executable), { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'close');
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const fixture = await replies.next();
  assert.ok(!fixture.done, 'Native witness fixture returned no public material');
  let queue = Promise.resolve();
  return {
    publicData: JSON.parse(fixture.value),
    answer(request, source = 'current') {
      const input = JSON.parse(new TextDecoder().decode(request));
      const result = queue.then(async () => {
        child.stdin.write(`${JSON.stringify({ request: input, source })}\n`);
        const reply = await replies.next();
        assert.ok(!reply.done, 'Native witness fixture returned no reply');
        return new TextEncoder().encode(reply.value);
      });
      queue = result.then(() => {}, () => {});
      return result;
    },
    async close() {
      await queue;
      child.stdin.end();
      const [code] = await exited;
      assert.equal(code, 0, 'Native witness fixture did not shut down cleanly');
    },
  };
}
