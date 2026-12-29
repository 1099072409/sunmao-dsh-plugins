# 榫卯 NextTodo · DSH 插件包

随 [榫卯 NextTodo](https://github.com/1099072409) 桌面程序内置的 DeepSeek Harness（DSH）插件源码与打包下载。

## 插件列表（v1.0.0）

| 插件 | 目录 | 作用 |
| --- | --- | --- |
| DSH 项目选择器 | `plugins/dsh-nexttodo/` | 在 DSH 里绑定榫卯项目：会话绑定即自动连接项目，注入项目记忆与任务树；从榫卯读项目列表、建项目 |
| DSH 会话中继 | `plugins/dsh-session-relay/` | 让榫卯「会话」页能读 DSH 会话全文、往会话里发消息、切换模型，并把**思考（reasoning）与正文**流式同步回榫卯 |
| DSH 记忆助手 | `plugins/dsh-memory/` | 每轮从榫卯内置记忆库召回相关生效记忆，并把会话里的对话记回记忆库 |
| DSH 常用语料 | `plugins/dsh-snippets/` | 在 DSH 输入框工具行加「语料」按钮：常用语料一点填入输入框，支持新增/编辑/删除（只存本机）；配合「DSH 项目选择器」生效 |

四个插件版本均为 `1.0.0`，仅在本机读写（默认连本机榫卯主机 `http://127.0.0.1:18900`），不含任何账号、密钥、遥测或远程上传逻辑。

## 下载

### 方式一：在榫卯 App 里下载 / 一键安装（推荐）

安装并打开榫卯 NextTodo → 左侧「插件」→ 在对应插件卡片上：

- **一键安装到 DSH**：自动检测 `~/.dsh`（也支持手动更换 DSH 数据目录），写入 `profiles/desktop` 并补 `cordis.patch.yml` / `package.json`，旧文件自动备份；装完重启 DSH 生效。
- **下载插件包（ZIP）**：桌面端弹出系统「另存为」保存；浏览器端直接下载 ZIP。

### 方式二：GitHub Releases 直接下载 ZIP

到 [Releases](https://github.com/1099072409/nexttodo-dsh-plugins/releases/latest) 下载对应 ZIP：

- `nexttodo-dsh-nexttodo-1.0.0.zip`
- `nexttodo-dsh-session-relay-1.0.0.zip`
- `nexttodo-dsh-memory-1.0.0.zip`
- `nexttodo-dsh-snippets-1.0.0.zip`
- `SHA256SUMS.txt`

ZIP 内是与 App 内置完全一致的文件（目录前缀为插件 id），供离线拷贝/审查/手动安装；**普通用户建议走方式一**，由榫卯自动处理 DSH profile 配置、路径与备份。

## 手动安装要点（高级用户）

DSH 数据目录默认是 `%USERPROFILE%/.dsh`（或环境变量 `DSH_HOME`）：

1. `dsh-nexttodo`：整个目录拷到 `<dsh>/profiles/desktop/node_modules/@local/dsh-nexttodo/`，在 `<dsh>/profiles/desktop/package.json` 的 `dependencies` 加 `"@local/dsh-nexttodo": "1.0.0"` 并加入 `dsh.profile.bundles`，在 `cordis.patch.yml` 的 `- insert:` 列表加 `id: nexttodo-project` 条目（`config.hubUrl` / `accountRoot` / `bindingsFile`）。
2. `dsh-session-relay`：`index.mjs` 拷到 `<dsh>/nexttodo-relay/index.mjs`，`cordis.patch.yml` 的 `- insert:` 列表加 `id: nexttodo-session-relay` 的 `file:///` 条目（`config.dir` 指向榫卯数据根的 `session-relay` 目录）。
3. `dsh-memory`：`index.mjs` 拷到 `<dsh>/nexttodo-memory/index.mjs`，`- insert:` 列表加 `id: nexttodo-memory` 的 `file:///` 条目。
4. `dsh-snippets`：目录拷到 `<dsh>/profiles/desktop/node_modules/@local/dsh-jsong-snippets/`，`package.json` 加依赖与 bundles；Loader 条目由 `dsh-nexttodo` 运行时挂载。

> 手动改 YAML 容易踩缩进/条目位置坑，能用 App 的「一键安装」就优先用它。

## 隐私与路径

- 所有默认路径都按当前用户目录推导（`USERPROFILE` / `HOME` / `DSH_HOME`），不写死特定用户名或账号目录。
- 插件不联网上报；只访问本机 DSH 数据目录与用户指定的本机/局域网榫卯主机。
- 发布前已检查：无密钥、无 token、无个人路径。
