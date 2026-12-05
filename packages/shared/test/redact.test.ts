import { describe, expect, it } from "vitest";
import { HttpRequestError } from "viem";
import { errorText, redactUrls } from "../src/redact.js";

describe("redactUrls", () => {
  it("keeps only scheme and host of every URL", () => {
    const text = "fetch https://user:pw@base-sepolia.g.alchemy.com/v2/SECRETKEY?x=1 and wss://rpc.example/ws/KEY2 failed";
    expect(redactUrls(text)).toBe("fetch https://base-sepolia.g.alchemy.com/<redacted> and wss://rpc.example/<redacted> failed");
  });

  it("redacts the URL viem quotes in an HTTP request error", () => {
    const err = new HttpRequestError({ url: "https://sepolia.unichain.example/rpc/APIKEY123", status: 500 });
    const text = errorText(err);
    expect({ leaks: text.includes("APIKEY123"), host: text.includes("https://sepolia.unichain.example/<redacted>") }).toEqual({
      leaks: false,
      host: true,
    });
  });
});
