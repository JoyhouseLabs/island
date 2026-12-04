name: 报告问题
about: 某个功能不工作，或者行为和说明不一致
labels: bug
body:
  - type: markdown
    attributes:
      value: 安全问题请不要写在这里，走仓库 Security 页面的 Report a vulnerability 私下报告。
  - type: textarea
    id: what
    attributes:
      label: 发生了什么
      description: 你看到的，以及你本来期望的。
    validations:
      required: true
  - type: textarea
    id: steps
    attributes:
      label: 怎么复现
      description: 从哪一页开始，依次做了什么。能固定复现的话请写清楚。
    validations:
      required: true
  - type: dropdown
    id: where
    attributes:
      label: 在哪里
      options:
        - 线上（island.joyhouse.chat）
        - 本地运行
        - 管理台
        - 持续集成
        - 文档
    validations:
      required: true
  - type: textarea
    id: env
    attributes:
      label: 环境
      description: 浏览器或手机型号、系统、屏幕大小；本地运行的话写提交号。
  - type: textarea
    id: notes
    attributes:
      label: 其他
      description: 截图、控制台报错、相关的议题或拉取请求。请不要粘贴真实玩家的数据或令牌。
