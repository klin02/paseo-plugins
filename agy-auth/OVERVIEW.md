Antigravity 账号在侧栏提供已保存账号的额度、手动切换 CLI 登录和重载空闲 Antigravity 会话。

在 Paseo daemon 所在机器安装 agy-auth 到用户的 `~/.local/bin/agy-auth`。使用官方 agy 登录，再通过账号面板或 `agy-auth add --target=cli` 保存当前登录。账号额度通过 agy-auth 查询。界面显示账号标识和别名、邮箱、保存状态、额度明细、重置时间和错误提示，不返回登录凭据。

切换前请先保存当前登录。若本机仍有 Antigravity 会话正在启动、执行任务、等待确认或处理后台工作，插件会拒绝切换。

只有 `agy-auth usage` 查询会从 Paseo 主机配置（默认 `~/.paseo/config.json`）的 `agents.providers["antigravity-cli"].env` 读取 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 和 `NO_PROXY`，并传给查询子进程。其他本地操作继承插件进程环境。此插件与 `paseo-agy-switch` 使用不同的账号存储。

现有 Antigravity CLI provider 选择 Default 后，新会话使用切换后的登录。批量重载只处理此主机上打开且空闲的 Antigravity 会话。现有 Usage 卡片仍按它自己的缓存周期刷新。
