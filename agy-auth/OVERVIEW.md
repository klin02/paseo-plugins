Antigravity 账号在侧栏提供已保存账号的额度、手动切换 CLI 登录和重载空闲 Antigravity 会话。

在 Paseo daemon 所在机器安装 agy-auth 到用户的 `~/.local/bin/agy-auth`。使用官方 agy 登录，再通过账号面板或 `agy-auth add --target=cli` 保存当前登录。账号额度通过 agy-auth 查询。插件只向界面返回账号名、邮箱、额度和重置时间。

现有 Antigravity CLI provider 选择 Default 后，新会话使用切换后的登录。批量重载只处理此主机上打开且空闲的 Antigravity 会话。现有 Usage 卡片仍按它自己的缓存周期刷新。
