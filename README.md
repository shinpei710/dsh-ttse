# DSH TTSE

为 DeepSeek Harness 提供跨会话的工作区经验。插件把 openJiuwen 的 Two-Track Self-Evolution（TTSE）移植到 DSH 的服务端。

- **FACT** 记录经过验证的环境事实，例如某项仓库检查必须在特定目录运行。
- **TIP** 记录经过实践的执行经验，例如遇到某类构建错误时，先检查哪项配置。
- **回合归纳** 在开启学习后，由工具错误、显式纠正或达到工具调用数量门槛触发。后台使用该回合最后一个 DSH 模型路由做判定和归纳。失败时可淘汰一条已检索且被证据推翻的记录，并沉淀修正。
- **检索** 通过 `ttse_consult` 对当前工作区做中英文 BM25 检索，每条轨道最多返回四条。模型收到经验后仍需核验。
- **维护** 合并归一化后相同的条目。每累计至少 50 次归纳，且距上次维护至少 24 小时，清理过期记录和 60 天前仅观察到一次的 TIP。超过 90 天的记录会先从检索结果排除。

## 安装

使用 Node.js 22.13 或更高版本。支持 DSH `0.2.2-rc.5` 和 `0.2.3-alpha.3`。

```sh
dsh plugin --profile web add github:shinpei710/dsh-ttse
```

重启 DSH Web 后，模型可以调用 `ttse_consult`。新安装的插件从空经验库开始。

## 开启学习

将下面这项追加到 `$DSH_HOME/profiles/web/cordis.patch.yml` 的已有 YAML 列表中，重启 DSH。未设置 `DSH_HOME` 时，其默认值是 `~/.dsh`。对其他长期运行的 profile，使用相应的目录。

```yaml
- id: dsh-ttse
  config:
    learn: true
    minToolCalls: 5
```

`learn` 默认关闭。开启后，后台归纳会给当前已配置的模型提供方发送剪裁后的用户文本、最终回复、工具名称及成功/失败状态，以及本轮检索到的经验。它会遮蔽常见凭证格式。工具参数、原始工具输出和附件不进入归纳请求。归纳会产生额外模型用量。关闭 profile 会取消后台工作，因此适合在 Web 等常驻 profile 中使用。

工作区以会话创建时的本地绝对工作目录为准，符号链接解析到同一目录。SQLite 经验库位于 `$DSH_HOME/dsh-ttse/bank.sqlite3`。数据库存储归纳记录、去重标记和维护计数。原始轨迹仍由 DSH 自己管理。插件使用 DSH 的本地文件系统和 LLM 服务，无需新增密钥或独立网络服务。

## 卸载

```sh
dsh plugin --profile web remove dsh-ttse
```

重启 profile 使卸载生效。如果也要删除经验库，关闭共用该 `DSH_HOME` 的 DSH 实例后，移除其中的 `dsh-ttse` 数据目录。

## 上游代码与移植范围

- [TTSE 核心源码](https://github.com/openJiuwen-ai/agent-core/tree/57ee93807ff7935baa817e626f63de723a8252fc/openjiuwen/agent_evolving/ttse)
- [TTSERail 生命周期实现](https://github.com/openJiuwen-ai/agent-core/blob/57ee93807ff7935baa817e626f63de723a8252fc/openjiuwen/harness/rails/evolution/ttse_rail.py)
- [JiuwenSwarm TTSE 使用文档](https://github.com/openJiuwen-ai/jiuwenswarm/blob/develop/docs/en/TTSE.md)

DSH 移植版把上游的多阶段判定、归因和归纳合并为一次模型调用，采用 SQLite 和 BM25。上游的向量混合检索、分类索引、多阶段语义合并及持久化轨迹导出未移植。许可证为 Apache-2.0，来源与版权见 [NOTICE](./NOTICE)。

## 本地测试

```sh
npm test
npm pack --dry-run
```

## 自动同步上游 TTSE

[Sync upstream TTSE with Copilot](https://github.com/shinpei710/dsh-ttse/actions/workflows/ttse-upstream.yml) 每天约日本时间 06:17 运行，也可以在 GitHub Actions 手动运行。它比较 `upstream-ttse.rev` 和 openJiuwen `agent-core` 的 `develop`，只跟踪 TTSE 模块和 `ttse_rail.py`。

源码有变化时，工作流使用仓库自带的令牌调用 Copilot CLI。Copilot 只能编辑插件源码和现有测试文件。工作流检查补丁，在无网络容器中运行语法检查、测试和打包检查，通过后将同步提交推送到默认分支。若没有需要移植的改动，只更新上游基准。失败的运行保留原基准，下一次可重试。

手动运行时可选 **Test Copilot authentication without making changes**，单独验证 Copilot 访问权限。Copilot 用量计入仓库所有者的 Copilot 席位，账户须有可用的额度或计费设置。[GitHub Copilot CLI 的 Actions 计费说明](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/copilot-cli-in-github-actions)
