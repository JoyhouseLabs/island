name: 内容贡献
about: 想加一门课程、一种动物、一个场景道具或一条互动
labels: content
body:
  - type: dropdown
    id: kind
    attributes:
      label: 想加什么
      options:
        - 课程（仓库里的课程文件）
        - 新的活动类型
        - 动物
        - 场景或道具
        - 点击或其他互动
        - 知识卡片、学习题库
        - 其他
    validations:
      required: true
  - type: textarea
    id: idea
    attributes:
      label: 内容是什么
      description: 面向谁、想让孩子发现或学到什么、大概的样子。课程可以直接贴文件内容。
    validations:
      required: true
  - type: textarea
    id: source
    attributes:
      label: 来源
      description: 原创的请写“原创”。用到第三方作品的角色、名称或素材时，请写明出处；这类内容由维护者决定是否采用。
    validations:
      required: true
  - type: checkboxes
    id: help
    attributes:
      label: 你打算
      options:
        - 自己提拉取请求（请先读 CONTRIBUTING.md）
        - 只提想法，请维护者来做
