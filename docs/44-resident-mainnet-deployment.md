# ERC-6551 居民基础合约主网部署

2026-11-06，用户确认已向专用部署钱包转入 BNB 后，核验 BSC 主网到账 0.003 BNB，完成两份基础合约的部署。**本次是链上基础合约上线，未铸造居民 NFT、未接入岛屿页面、未变更当前游戏/API/管理台。**

## 地址与交易

网络 BNB Smart Chain（chainId 56），管理员/部署者均为 `0x8Ac5fa920d2539a41c35660787e1258132D65949`。

| 合约 | 地址 | 区块 | gas |
|---|---|---:|---:|
| ResidentAccount | `0x3A459C721e6dEa062DDD0Cc6917A41f0295cA9BD` | 131994626 | 1350353 |
| ResidentNFT | `0xb35d63e3766A8A7855A5890013DA24b2A1E0434d` | 131994742 | 1536630 |

- 账户实现交易：[0xdbbc925bdd08055629810da27aa4f76f5b1652b333bba803c94f0f32f68153a0](https://bscscan.com/tx/0xdbbc925bdd08055629810da27aa4f76f5b1652b333bba803c94f0f32f68153a0)，nonce 0。
- NFT 交易：[0x7005e847c420e508c16a536c68272d230e000d243316b5cdf383ae6e360d80c8](https://bscscan.com/tx/0x7005e847c420e508c16a536c68272d230e000d243316b5cdf383ae6e360d80c8)，nonce 1。
- 两笔 receipt 均 status=1。复核时分别已有 180 和 64 个区块确认，receipt 区块哈希未变。
- gasPrice 均为 0.05 Gwei；实际共用 2,886,983 gas，消耗 **0.00014434915 BNB**，核验时钱包剩余 **0.00285565085 BNB**。没有发出额外转账或铸造交易，余款保留在原钱包。
- 公开机器可读清单：[open/chain/deployments/56.json](../open/chain/deployments/56.json)，已随开源提交 `abe83ce` 保存。

## 签名、模拟与验证

源码来自开源提交 `1d39936`，Solidity `0.8.30+commit.73712a01`，optimizer 200，EVM Cancun，bytecodeHash none。编译 artifact 的所有源码 keccak 与提交内容一致；独立重建 Standard JSON 后创建字节码再次逐字节一致。既有 35 项合约测试通过，核心合约未再改动。

本机 Forge 联网时触发 macOS system-configuration NULL object 错误，未发送交易。改为以下过程：

1. 主网 RPC 核验 chainId、标准 Registry runtime、钱包余额、pending nonce 0、预计创建地址未占用。
2. 两份创建交易均执行 `eth_call` 和 `eth_estimateGas`。第二笔模拟仅暂时覆盖 sender nonce=1、第一份合约的已验证 runtime，不写主网状态。显式设置模拟 gas 上限，避免 RPC 默认 550,000,000 gas 引起虚假的余额不足。逐字节比较模拟 runtime，并核验 NFT immutable 的实现地址与链 ID。
3. gas estimate 分别 1,362,237 与 1,549,993；加 30% 后签名 gasLimit 为 1,770,909 与 2,014,991，最大总费用 0.000189295 BNB，低于 0.001 BNB 操作限额。
4. Cast 使用本机加密 keystore 与口令文件离线签名，不导出明文私钥。签后解码检查 signer、chainId=56、nonce、to=null、value=0、完整创建输入、gas 与 hash。
5. 远端只收到已签名的两笔特定创建交易，没有收到 keystore、口令或私钥。先发 nonce 0，确认成功并核对代码后，再以真实主网状态模拟和发送 nonce 1。
6. 最终核验运行时代码、NFT immutable 参数、owner、accountImplementation、residentChainId；交易输入与本地编译产物一致。

标准 Registry：`0x000000006551c19487814612e58FE06813775758`；runtime code hash：`0xda1d5b06e579f9e42e59b00fbc22939896ecb38dc8830d40de0a2508fecd6735`。主账户 salt=0。

## 源码公开验证

- [ResidentAccount / Sourcify](https://repo.sourcify.dev/56/0x3A459C721e6dEa062DDD0Cc6917A41f0295cA9BD)：创建和 runtime 均 match，验证 ID `22756ee9-c799-4287-b1eb-3c152baaae63`。
- [ResidentNFT / Sourcify](https://repo.sourcify.dev/56/0xb35d63e3766A8A7855A5890013DA24b2A1E0434d)：创建和 runtime 均 match，验证 ID `4231b3be-eef9-4cf6-8052-7d899ac9b836`。
- Sourcify 自动同步 Etherscan 时返回 `Daily limit of 500 source code submissions reached`。因此不声称 BscScan 已显示源码验证标记；Sourcify 验证和本地/链上代码比对已完成。源码验证不是独立安全审计。

## 留存与后续边界

本机证据在 `.local/erc6551-mainnet-deployment/`，含完整 plan、模拟结果、已签名交易、receipt、运行时代码验证、标准编译输入与 Sourcify 结果。钱包仍保存在 `.local/wallets/island-resident-deployer/`，不得提交或上传。远端证据目录 `/root/island-chain-release/20261106-residents-v1` 仅含公开部署数据与签过的限定交易，无私钥。

链上部署不能通过网站回滚撤销。当前合约没有代理升级入口；如需换实现/收藏品，必须明确新地址与迁移方案。不要把发布另一份合约当作对旧地址的修复。

现有 Island 仍为 `20261106-resident-agents-v1`。居民实例持久化、钱包绑定、NFT 归属同步、链下授权撤销、记忆分层与页面接入仍未完成，见 [docs/42](42-resident-erc6551.md)。没有自动铸造水伊布或其他动物，也没有赋予模型链上资金权限。

本机公开部署证据压缩包 `.local/erc6551-mainnet-deployment.tgz` 的 SHA-256 为 `c69da8f855359ab2f81ad72c55963352bdd127d2f908aea8ef97579d2bd79df3`；不含 keystore 或口令。
