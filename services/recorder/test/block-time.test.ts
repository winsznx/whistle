import { describe, expect, it } from "vitest";
import { BlockTimeResolver } from "../src/block-time.js";
import type { RawLog } from "../src/raw-log.js";
import { FakeChainRpc, silentLog } from "./helpers.js";

function lasnaLog(blockTimestamp: `0x${string}`): RawLog {
  return {
    address: "0x19502bc1499375bfaebde4eb585b02173e71882b",
    topics: [],
    data: "0x",
    blockNumber: "0x64",
    blockHash: "0x01",
    transactionHash: "0x02",
    logIndex: "0x0",
    removed: false,
    blockTimestamp,
  };
}

describe("BlockTimeResolver", () => {
  it("reads the header when a log reports a zero block timestamp, as Lasna's RPC does", async () => {
    // #given
    const rpc = new FakeChainRpc(5318007);
    rpc.headers.set(100, { number: "0x64", timestamp: "0x6b142078" });
    const clock = new BlockTimeResolver(rpc, false, silentLog);

    // #when
    const ms = await clock.blockMs(lasnaLog("0x0"));

    // #then
    expect(ms).toBe(0x6b142078 * 1000);
  });
});
