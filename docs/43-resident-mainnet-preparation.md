# ERC-6551 居民主网部署准备

状态更新：基础合约已部署 BSC 主网，见 [实际部署记录](44-resident-mainnet-deployment.md)。以下保留此阶段的设计/准备记录，游戏 NFT 接入仍未完成。

2026-11-06，用户在生成部署钱包后提出“我们在正式网上部署如何”。已准备 BSC 主网部署入口和费用预算；**尚未广播交易、尚未部署居民合约，也未更改当前线上 Island 服务。**

## 钱包与密钥

依用户要求在本机生成专用钱包，使用 Foundry 生成加密 keystore；本机私有目录 `.local/wallets/island-resident-deployer/` 为 0700，keystore 与独立口令文件均为 0600，受 `.gitignore` 排除。解密派生地址检查通过，没有打印或导出明文私钥，没有上传钱包到远端服务器。公开地址与用途记录在该目录的 `public.json`；同机保存口令的方式仍属于部署热钱包，不等同于硬件钱包或多签保管。

## 主网检查与费用

通过服务器发送只读 RPC 请求核对 `https://bsc-dataseed.bnbchain.org`：

- chainId = 56，核验区块 `131935302`。
- 标准 Registry `0x000000006551c19487814612e58FE06813775758` 的 runtime 与 ERC-6551 fixture 完全一致。
- 专用钱包当时余额 0 BNB、pending nonce 0。
- 当时 gasPrice = 50,000,000 wei（0.05 Gwei）。以本地两份合约部署模拟加余量的 **3,500,000 gas 规划预算**计算，费用约 **0.000175 BNB**。这不是 RPC 精确 gas estimate，也不是报价承诺；只覆盖基础合约部署，不含批量铸造、游戏接入或后续操作。发送前必须重新模拟、核对余额与 gas 报价。
- 远端只读工具运行后已清理临时目录；没有使用钱包密钥，没有发送链上交易。

## 实现与验证

开源客户端提交：`1d39936`。

- 新增 `open/chain/script/DeployResidentsMainnet.s.sol`，只接受链 56；原 `DeployResidents.s.sol` 仍只接受 97。
- 主网管理员公开地址作为显式函数参数传入，标准 Registry code hash 和非零管理员均在广播前检查。主网入口只部署 `ResidentAccount` 与 `ResidentNFT`，不铸造、不发送代币、不配置无限委托。
- 新增 5 项测试：主网模拟发行与转移后撤权、拒绝测试网、拒绝其他链、Registry 不符拒绝、零管理员拒绝。完整 35 项合约测试通过；日志 `.local/erc6551-mainnet-tests.log`。
- 测试初次并行运行时发现两个测试套件改写同一个进程环境变量导致交叉影响；改为主网管理员显式参数，消除共享环境依赖后全量通过。
- 核心 NFT/账户合约没有修改，部署入口支持不等于安全审计完成。合约仍未经独立审计；建议首批限量、只放操作所需资金。

## 实际发送后的验收要求（待执行）

核对两笔成功 receipt、实际 chainId、sender、nonce、gas 与合约地址；核对账户实现部署代码、NFT 部署代码中的 immutable 参数、owner、accountImplementation、residentChainId。保存可复现源码与编译参数，完成区块浏览器源码验证；按实际地址配置后续服务。只有这些检查通过后才能记录“合约已上线”。

钱包绑定、居民实例持久化、NFT 所有权同步与链下任务撤权仍属于 docs/42 的后续接入工作，不能把本次基础合约部署准备描述为所有动物已经成为 NFT。

后续状态：2026-11-06 用户确认充值后，两份基础合约已部署 BSC 主网并通过 Sourcify 验证；历史准备过程保持原样。实际地址与费用见 [主网部署记录](44-resident-mainnet-deployment.md)，游戏 NFT 接入仍未完成。
