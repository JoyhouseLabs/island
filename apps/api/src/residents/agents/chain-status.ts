import { createHash } from "node:crypto";
import { Controller, Get, Header, Injectable, Inject } from "@nestjs/common";
import { residentChain, type ResidentChainStatus } from "@island/contracts";

// SHA-256 of the exact deployed runtimes, including NFT immutable values.
// Reproduced from the independently verified deployment evidence in docs/44.
const runtimeHashes = [
  [
    residentChain.nft,
    "9f55f3c604c27152d34e143492d56a0ff9aa7de6c6e8fbec115efbd2a41ee54d",
  ],
  [
    residentChain.implementation,
    "1b82c0c29d824291b8be56b79332c4e1eb6212709f3f532b67960e191b519c4b",
  ],
  [
    residentChain.registry,
    "d7df998352f46d061e9e27c6a17d5108d7439482cb136c45e0f0733c7bd3da56",
  ],
] as const;
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
class ChainMismatch extends Error {}
function requireMatch(condition: boolean) {
  if (!condition) throw new ChainMismatch();
}
function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value))
    throw new Error("Invalid RPC quantity");
  return BigInt(value);
}

function unavailableChainStatus(): ResidentChainStatus {
  return {
    deployment: residentChain,
    integration: "contracts_only",
    verification: "unavailable",
    checkedAt: new Date().toISOString(),
    block: null,
    administrator: null,
  };
}

/** Read-only: never signs, sends transactions, or uses deployment credentials. */
export async function readResidentChain(
  rpc: Rpc,
): Promise<ResidentChainStatus> {
  const result = unavailableChainStatus();
  try {
    requireMatch(quantity(await rpc("eth_chainId", [])) === 56n);
    const height = quantity(await rpc("eth_blockNumber", []));
    requireMatch(height >= BigInt(residentChain.deploymentBlock) + 15n);
    const block = "0x" + (height - 15n).toString(16);
    // Keep all reads on one confirmed block; do not mix moving latest states.
    const calls = [
      "0x11464fbe", // accountImplementation()
      "0xcb8b99c5", // residentChainId()
      "0x8da5cb5b", // owner() — may legitimately change via Ownable2Step
    ];
    const [codes, getters] = await Promise.all([
      Promise.all(
        runtimeHashes.map(([address]) => rpc("eth_getCode", [address, block])),
      ),
      Promise.all(
        calls.map((data) =>
          rpc("eth_call", [{ to: residentChain.nft, data }, block]),
        ),
      ),
    ]);
    codes.forEach((code, index) => {
      requireMatch(
        typeof code === "string" && /^0x(?:[0-9a-f]{2})+$/i.test(code),
      );
      const hash = createHash("sha256")
        .update(Buffer.from((code as string).slice(2), "hex"))
        .digest("hex");
      requireMatch(hash === runtimeHashes[index]![1]);
    });
    const word = (value: string | number) =>
      "0x" + BigInt(value).toString(16).padStart(64, "0");
    requireMatch(getters[0] === word(residentChain.implementation));
    requireMatch(getters[1] === word(56));
    requireMatch(
      typeof getters[2] === "string" &&
        /^0x0{24}[0-9a-f]{40}$/i.test(getters[2]),
    );
    result.administrator = "0x" + (getters[2] as string).slice(-40);
    result.block = (height - 15n).toString();
    result.verification = "verified";
  } catch (error) {
    result.verification =
      error instanceof ChainMismatch ? "mismatch" : "unavailable";
  }
  result.checkedAt = new Date().toISOString();
  return result;
}

@Injectable()
export class ResidentChainService {
  private cached?: { expires: number; value: ResidentChainStatus };
  private pending?: Promise<ResidentChainStatus>;
  status(): Promise<ResidentChainStatus> {
    if (process.env.RESIDENT_CHAIN_RPC_ENABLED === "false")
      return Promise.resolve(unavailableChainStatus());
    if (this.cached && Date.now() < this.cached.expires)
      return Promise.resolve(this.cached.value);
    if (this.pending) return this.pending;
    const signal = AbortSignal.timeout(10000);
    this.pending = readResidentChain(async (method, params) => {
      const response = await fetch("https://bsc-dataseed.bnbchain.org", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        redirect: "error",
        signal,
      });
      if (!response.ok) throw new Error("RPC unavailable");
      const body = (await response.json()) as {
        id?: number;
        error?: unknown;
        result?: unknown;
      };
      if (body.id !== 1 || body.error || body.result === undefined)
        throw new Error("RPC unavailable");
      return body.result;
    })
      .then((value) => {
        this.cached = {
          expires:
            Date.now() + (value.verification === "verified" ? 60000 : 15000),
          value,
        };
        return value;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
}

@Controller("residents/chain")
export class ResidentChainController {
  constructor(
    @Inject(ResidentChainService) private chain: ResidentChainService,
  ) {}
  @Header("Cache-Control", "no-store")
  @Get() status() {
    return this.chain.status();
  }
}
