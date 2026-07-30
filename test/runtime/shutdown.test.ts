import { describe, expect, test } from "bun:test";
import { drainWithDeadline } from "../../src/runtime/shutdown";

describe("bounded runtime shutdown", () => {
  test("waits for the server and active delivery on a graceful drain", async () => {
    const calls: string[] = [];
    const result = await drainWithDeadline({
      stopGracefully: async () => {
        calls.push("stop");
      },
      forceStop: async () => {
        calls.push("force");
      },
      activeDelivery: Promise.resolve().then(() => {
        calls.push("delivery");
      }),
      timeoutMilliseconds: 100,
    });

    expect(result).toBe("graceful");
    expect(calls).toContain("stop");
    expect(calls).toContain("delivery");
    expect(calls).not.toContain("force");
  });

  test("force-closes the server when delivery does not drain before the deadline", async () => {
    let forceStops = 0;
    const result = await drainWithDeadline({
      stopGracefully: async () => await new Promise(() => {}),
      forceStop: async () => {
        forceStops += 1;
      },
      activeDelivery: new Promise(() => {}),
      timeoutMilliseconds: 5,
    });

    expect(result).toBe("forced");
    expect(forceStops).toBe(1);
  });
});
