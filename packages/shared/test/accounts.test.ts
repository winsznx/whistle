import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { botAccounts, botTagFor } from "../src/accounts.js";

const MNEMONIC = "test test test test test test test test test test test junk";
const DEMO_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba";

describe("bot accounts", () => {
  it("derives honest, courtside and maker from indices 0, 1, 2", () => {
    const bots = botAccounts(MNEMONIC);
    expect(bots.honest.address).toBe("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
    expect(bots.courtside.address).toBe("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
    expect(bots.maker.address).toBe("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
  });

  it("tags bot and guided wallets case-insensitively and others as null", () => {
    const env = { BOTS_MNEMONIC: MNEMONIC, DEMO_PRIVATE_KEY: DEMO_KEY };
    expect(botTagFor("0x70997970c51812dc3a010c7d01b50e0d17dc79c8", env)).toBe("courtside");
    expect(botTagFor(privateKeyToAccount(DEMO_KEY).address, env)).toBe("guided");
    expect(botTagFor("0x0000000000000000000000000000000000000001", env)).toBeNull();
  });

  it("accepts public addresses for services without keys", () => {
    const env = { BOT_ADDRESSES: "maker:0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", DEMO_ADDRESS: "0x0000000000000000000000000000000000000002" };
    expect(botTagFor("0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc", env)).toBe("maker");
    expect(botTagFor("0x0000000000000000000000000000000000000002", env)).toBe("guided");
  });
});
