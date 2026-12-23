# Highyun Harness 各端打包指令

以下命令均在 `highyun-harness` 仓库根目录运行，不在外层 `HighyunHarness` 或上游对照仓库中执行。仓库指定 `pnpm 11.28.5`，Node.js 版本要求为 `^24.22.3 || >=26.13.1`；当前 fork 固定 Node.js `26.14.0`，Windows 桌面打包文档建议使用 Node 24。

首次检出或锁文件更新后安装依赖：

```sh
pnpm install --frozen-lockfile
```

## 高云登录环境

Web、macOS 与 Windows PC 共用 Host 请求配置。`pnpm run dev:web` 和 `pnpm run dev:desktop` 默认选 `dev`；常规 Web 启动和已打包桌面应用默认选 `prod`。构建参数 `--profile local` 不改变登录环境。

Windows 和 macOS 共用桌面欢迎页。高云登录模式下，欢迎页只保留「登录」，不显示上游的「添加 API Key」按钮；Web 和设置页不受影响。

| 环境变量 | 作用 | 默认值 |
| --- | --- | --- |
| `HIGHYUN_API_ENV` | 显式选 `dev` 或 `prod` | 由启动方式决定 |
| `HIGHYUN_API_BASE_URL_DEV` | 开发环境 API 地址 | `https://test.ai.highyun.net` |
| `HIGHYUN_API_BASE_URL_PROD` | 生产环境 API 地址 | `https://test.ai.highyun.net` |

变量设在启动 Web Host 或桌面应用的进程环境中，修改后重启。Web 由部署机器连接登录服务，桌面由本机 Host 连接；三端都不会从浏览器直接请求上游。开发和生产默认使用同一个 HTTPS 地址，显式设置的环境变量优先。

Host 使用 `/admin/harness/login`、`/admin/harness/login/org` 和 `/admin/harness/logout`。登录请求将 `password` 按 UTF-8 转为标准 Base64。Base64 是编码，不替代 HTTPS 的传输加密。

高云网关的模型列表和对话分别使用 `/admin/harness/v1/models` 和 `/admin/harness/v1/chat/completions`。登录响应中的旧网关基址 `/harness/v1` 会自动加上 `/admin`；已经保存旧基址的用户需要重新登录以刷新配置。

登录接口完成身份验证后必须返回 `data.gateway`。Host 每次登录都用本次返回的 `base_url` 和 `gateway_token` 请求 `GET {base_url}/models`，不读取登录响应里的 `gateway.models`，也不回退到上次的模型列表。请求成功后更新高云管理的提供方配置；网关返回空列表就清空模型，查询失败则提示重试且不保存本次登录。

Highyun Harness 的「设置 → 模型」不允许新增或删除提供商。高云账号自动同步的提供商可以通过「获取可用模型」勾选要使用的模型，不能手动添加模型，也不能编辑 API Key 或连接配置。重新登录时会重新同步网关的模型列表。

## Web

完整构建会生成 Web 入口、动态客户端插件和 Host 所需产物。`DSH_GATE_CONCURRENCY=1` 限制构建步骤并发，适合希望降低本机资源占用时使用。

```sh
DSH_GATE_CONCURRENCY=1 pnpm run build:artifacts --profile local
DSH_HOME="$PWD/../.highyun-harness" pnpm dsh web
```

启动后访问 `http://127.0.0.1:3080`，以终端打印的地址为准。若端口已有旧实例，先停止旧实例再启动；无需清空本地数据。

仅修改 `index.html` 或 favicon 等 Web 入口资源、且已有完整产物时，可用 `pnpm run build:web` 局部构建。入口输出在 `apps/web/dist/`，不能单独复制到静态服务器作为完整部署；应用仍需要 Node Host 提供动态插件、API 和 WebSocket。改动登录、主题或其他客户端插件后，优先跑完整构建。

### 部署到服务器

在目标服务器检出 **Highyun fork**，安装本指南开头指定的 Node.js 与 pnpm，先执行 `pnpm install --frozen-lockfile`，再执行上面的 `build:artifacts`。建议直接在目标平台构建，避免搬运本机生成的原生依赖。用专用非 root 用户运行服务，将 `DSH_HOME` 指向该用户可写的持久目录（下例为 `$HOME/.highyun-harness`）；更新代码、重建或重启时继续使用同一目录，并限制目录和备份的访问权限。

**方案 A：个人使用，走 SSH 隧道。** 在服务器的仓库根目录运行：

```sh
DSH_HOME="$HOME/.highyun-harness" pnpm dsh web \
  --host 127.0.0.1 --port 3080 --no-open
```

在自己的电脑另开终端执行 `ssh -N -L 127.0.0.1:3080:127.0.0.1:3080 user@server.example.com`（替换 SSH 用户和地址）。保持隧道开启，在本机浏览器打开服务端打印的含启动 token 的 `http://127.0.0.1:3080/…` 完整链接。不需要开放服务器的 `3080` 端口；先确认本机 `3080` 未被其他实例占用。

**方案 B：使用域名，通过 Nginx 提供 HTTPS。** 先将实际域名解析到服务器并配置有效 TLS 证书。Nginx 与 Node Host 在同一台服务器时，Host 继续只监听回环地址，不对外开放 `3080`。在服务器仓库根目录运行（替换示例域名）：

```sh
DSH_HOME="$HOME/.highyun-harness" pnpm dsh web \
  --host 127.0.0.1 --port 3080 --no-open \
  --public-url https://harness.example.com/ --trusted-host harness.example.com
```

将下面的 `location` 放进该域名已有的 HTTPS `server` 块，示例使用域名根路径，`proxy_cookie_flags` 需要 Nginx 1.19.3 或更新版本：

```nginx
location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_cookie_flags ~ secure;
    access_log off;
}
```

运行 `sudo nginx -t`，通过后再执行 `sudo systemctl reload nginx`（适用于 systemd Linux）。`--public-url` 只决定公告链接，`--trusted-host` 才允许浏览器以该域名访问；它们都不替代认证。首次访问使用启动时打印的完整 HTTPS 链接，由应用将 token 换成会话 Cookie。含 token 的 URL 和启动日志应视为凭据，不要贴到群聊或写入代理、网关的访问日志。建议将域名入口限制在 VPN 或受信网络内，只给可信操作者访问；服务能访问宿主机上运行用户有权访问的工作区，并执行工具。

**上线检查：** 用启动链接打开页面，刷新后确认仍能进入。登录高云账号同步模型，再发一条测试消息确认 API 和 WebSocket 都能工作。长期运行时，用 `systemd` 等进程管理器托管服务，设置仓库为工作目录，并为服务用户配置 Node、pnpm 的可执行路径和固定 `DSH_HOME`。若需要部署到 `/ui/` 等子路径，代理还要剥离前缀并改写 Cookie 路径，见[上游反代指南](docs/user/guide/public-deployments.zh.md)。

## macOS

在 Apple Silicon Mac 上构建 ARM64 本地测试包：

```sh
pnpm run package:desktop:mac:arm64:unsigned --check
pnpm run package:desktop:mac:arm64:unsigned
```

Intel 目标将命令中的 `mac:arm64` 换为 `mac:x64`；在 Apple Silicon 上构建 x64 需要 Rosetta。桌面打包会自行构建依赖，不用先跑 `build:web`。

```sh
pnpm run package:desktop:mac:x64:unsigned --check
pnpm run package:desktop:mac:x64:unsigned
```

- 输出目录：`apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/`；Intel 目标为 `mac-x64`。成功时终端会打印 `DMG:` 和绝对路径。
- 测试包不需要 Apple 证书、Apple 账号或 `.env.macos`。应用用本地 ad-hoc 签名，DMG 不签名，也没有 Apple 公证。可以挂载 DMG 并复制应用；首次启动可能需要在「系统设置 → 隐私与安全性」中批准，受设备策略限制。
- 正式分发使用 `pnpm run package:desktop:mac:arm64`（Intel 对应 `mac:x64`），按 [macOS 配置模板](apps/desktop/.env.macos.example) 配置发布环境、Developer ID Application 证书和私钥（`.p12`）、Team ID 及一套 Apple 公证凭据。真实凭据不提交到 Git。

### Electron 下载超时

如果 `download:electron` 阶段出现 `fetch failed`，且 `events.jsonl` 显示连接 `github.com:443` 超时，可以用以下命令重试。`ELECTRON_MIRROR` 只对本次命令生效。重试前先确认没有其他打包进程写入同一目标目录。

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
pnpm run package:desktop:mac:arm64:unsigned
```

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
pnpm run package:desktop:mac:x64:unsigned
```

如果超时发生在 `prepare:primary-runtime`，切换 Electron 镜像不会加速该阶段。若同时希望延长 Node.js、Python 等运行时资源的下载等待时间，可在同一条命令里加上 `DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS`：

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS=3600000 \
pnpm run package:desktop:mac:arm64:unsigned
```

## Windows

本仓库的 Windows 安装包须在 Windows x64 机器或 runner 上构建。准备 Git、PowerShell 7、`tar`、Python、Visual C++ Build Tools、Windows SDK 和 .NET SDK。

本地无签名构建和 `--check` 不需要创建 `apps/desktop/.env.windows`。未选择发布预设且该文件不存在时，脚本使用独立的本地 App ID 和不可解析的 `.invalid` 策略地址，仅用于本地打包验证。需要验证真实更新策略时，参考 [Windows 配置模板](apps/desktop/.env.windows.example) 创建该文件，填写 `DSH_DESKTOP_APP_ID` 和对应环境的 HTTPS 策略服务地址；已有配置仍会完整校验。

```powershell
pnpm run package:desktop:win:x64:unsigned --check
pnpm run package:desktop:win:x64:unsigned
```

- 输出目录：`apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/`，产物为 `.exe`。
- 测试包不需要代码签名证书或 EV Token。安装时可能出现 SmartScreen 警告，也可能受设备管理策略限制。
- 正式分发使用 `pnpm run package:desktop:win:x64`。本仓库的签名流程使用代码签名证书、SignTool 和硬件 Token 中的私钥，具体配置见 [Windows 签名文档](apps/desktop/windows-signing/README.zh.md)。证书私钥和 PIN 不提交到 Git。

## 找不到安装包

`--check` 只做前置检查，不会生成安装包。`.desktop-build` 是隐藏目录，打包日志在 `apps/desktop/.desktop-build/packaging-runs/`。找不到产物时，先确认完整构建已退出，再查看最新一轮的 `result.json` 和 `events.jsonl`；缺少 `result.json` 不能视为成功。构建完成后仍应在目标设备上实际安装并启动一次。

签名包的默认产物目录为对应目标下的 `artifacts/`。安装包文件名以 `highyun-harness` 开头，例如 `highyun-harness-<版本>-mac-arm64-unsigned.dmg` 和 `highyun-harness-<版本>-win-x64-unsigned.exe`。如果有按旧文件名前缀查找安装包的脚本，请改用新前缀；之前生成的安装包不会自动更新。macOS 安装后显示为 `HIGHYUN Harness`，Windows 安装和卸载向导、快捷方式和系统应用列表也显示 `HIGHYUN Harness`。新版卸载器为 `Uninstall HIGHYUN Harness.exe`；主程序仍保留内部 `DeepSeek Harness.exe` 文件名以兼容现有安装和 `dsh` 启动脚本。

Windows 托盘和退出确认弹窗复用安装包内的高云 `resources/icon.png`，不再打包上游的鲸鱼托盘图标。托盘悬停提示及右键菜单使用 `HIGHYUN Harness` 品牌名。macOS 不显示托盘图标。

Windows 和 macOS 的应用菜单与「关于」面板使用 `HighYun Harness`，macOS 菜单的「隐藏」和「退出」也使用该名称，不影响应用安装名或用户数据目录。

参考：[仓库开发文档](docs/development.zh.md) · [桌面打包文档](apps/desktop/packaging/README.zh.md)

## 双代码推送

在仓库根目录的 `master` 分支操作。代码只需提交一次；`origin` 从 GitHub 拉取，并配置了 GitHub 和阿里云 Codeup 两个推送地址。先确认 `git remote get-url --push --all origin` 列出两个地址，再使用 `git push origin master` 双推。

```sh
git status --short --branch
git remote get-url --push --all origin
git add -- path/to/changed-file
git diff --cached
git commit -m "fix: describe the change"
git push origin master
```

将 `path/to/changed-file` 替换为实际要提交的文件路径，可以列出多个文件。提交前确认没有暂存 `.env`、证书或其他凭据。

双推不是原子操作：一个仓库成功，不代表另一个也成功。用以下指令核对两个远程 `master` 的提交号是否都与本地 `master` 一致：

```sh
git rev-parse master
git ls-remote https://github.com/Lzq811/highyun-harness.git refs/heads/master
git ls-remote https://codeup.aliyun.com/68b9246194fa1f53c814dc9c/frontend/highyun-harness.git refs/heads/master
```

如果 `origin` 未配置双推，分别执行下面两条；如果只有一个仓库推送失败，解决网络或凭据问题后只补推失败的一端，不用重新提交。

```sh
git push https://github.com/Lzq811/highyun-harness.git master
git push https://codeup.aliyun.com/68b9246194fa1f53c814dc9c/frontend/highyun-harness.git master
```

### 版本更新描述

HighYun Harness 的 Web、macOS 和 Windows 使用同一个产品版本，从同一个高云源码提交构建。Web 通过服务器部署更新；桌面端通过安装包更新。同步 GitHub / Codeup 或从 DeepSeek 同步 fork，只会更新源码，不会给用户推送新版。

#### 更新版本号指令

在 `highyun-harness` 仓库根目录执行。确认待发布改动已提交、工作区干净后，将 `0.2.3` 换成确认过的目标版本：

```sh
git status --short --branch
pnpm run release:dsh 0.2.3 --dry-run
pnpm run release:dsh 0.2.3
git log -1 --oneline
```

先用 `--dry-run` 预览，确认后再执行不带该参数的命令。正式升版会统一更新相关 `package.json` 和 `pnpm-lock.yaml`，并创建本地 Git 提交；不会推送、打包或发布。

#### 1. 同步上游并确定版本 -- 手动操作

1. 先把 DeepSeek 的更新合入高云集成分支，在该分支处理冲突。重点确认高云登录、网关模型、品牌和桌面更新配置没有被上游改回去。不要用上游提交直接覆盖高云 `master`。
2. 记下 DeepSeek 上游版本或标签及其 commit SHA。高云版本可以沿用上游版本作为起点，但不必始终相同。例如，基于上游 `0.2.3` 的高云版只修了高云登录，可以发高云 `0.2.4`，上游基线仍记为 `0.2.3` 对应的提交。
3. 发布前确定完整版本号。正式版用 `X.Y.Z`，候选版可用 `X.Y.Z-rc.1`。同步上游后，如果上游版本号低于或等于已经发布的高云版本，不要拿它直接发版。新版本必须高于目标用户已安装的版本；不复用已发布版本号来覆盖不同内容。
4. 按[更新版本号指令](#更新版本号指令)统一升版，不要单独修改某一端的 `package.json`。

待版本提交进入发布分支后，记录用于构建的完整 SHA，可用 `dsh-v<版本>` 标签定位源码。现有桌面生产发布流程另用 `desktop-v<版本>` 记录实际发布的构建。建议每版保留：高云版本、上游版本或标签、上游 SHA、高云构建 SHA、各端产物及校验值、变更说明和回退目标。

#### 2. Web：构建并切换服务器版本

在服务器的新版发布目录中，检出已确认的高云发布提交，安装锁定依赖并构建：

```sh
git rev-parse HEAD
pnpm install --frozen-lockfile
DSH_GATE_CONCURRENCY=1 pnpm run build:artifacts --profile local
```

构建成功后，将现有服务的工作目录切换到新版，再按 [Web 部署说明](#部署到服务器)重启 Node Host。继续使用相同的持久化 `DSH_HOME`，保留上一版发布目录；不要只替换 `apps/web/dist/`，Web 客户端还依赖同版 Host 和动态插件。上线后验证高云登录、组织选择、模型列表、消息收发和 WebSocket。出现故障可切回上一版目录并重启；如涉及数据迁移，先确认旧版兼容性，必要时按备份恢复预案处理。

#### 3. 桌面端：高云版本检查、下载安装包并手动安装

没有 Developer ID、Apple 公证或 Windows 代码签名时，使用本地测试包。各平台从同一个高云提交构建；macOS 两条命令按目标架构选择，Windows 命令在 Windows x64 机器执行：

```sh
pnpm run package:desktop:mac:arm64:unsigned
pnpm run package:desktop:mac:x64:unsigned
pnpm run package:desktop:win:x64:unsigned
```

已打包的桌面端进入已登录工作区时自动检查，也可从菜单选择「检查更新」。Host 使用当前高云登录 Token 向 `/admin/harness/version` 发送 `POST` 请求，参数只有 `platform`（`mac` 或 `windows`）。接口返回的版本只要与已安装版本不一致，就提示可下载；这也包括后台指定较旧版本的情况。Web 端不调用此接口。

用户确认并选择保存位置后，Host 重新检查分配的版本，再向 `/admin/harness/package/download` 发送相同平台参数。下载接口直接返回安装包：macOS 为 `.dmg`，Windows 为 NSIS `.exe`。有 `Content-Length` 时显示百分比，否则显示已下载量；下载成功后可在文件夹中查看，退出旧应用再手动覆盖安装。取消或下载失败不保留未完成的安装包。后台下载接口不收版本号或架构：联调时须确认它返回该公司、该平台的分配版本，以及 macOS 安装包与目标机器架构匹配。

无签名测试包不带旧的 `electron-updater` 普通更新配置，但可以通过高云接口手动下载安装包。先在目标设备实测旧版到新版，核对应用标识、安装位置、历史会话和设置；不要为安装而关闭系统安全保护。用 `--check` 可以先检查打包条件，但不会生成安装包。

签名版验收前，Windows 和 macOS 的插件列表暂时隐藏「自动电脑操作」「Codex 子智能体」「Claude Code 子智能体」。此限制仅影响桌面端展示，不会停用或卸载已有插件。签名版验收通过后，移除 [插件列表](packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx)中的 `HIGHYUN_HIDDEN_DESKTOP_BUNDLES` 及其过滤条件，并更新对应测试。

#### 4. 桌面端：原 YAML 更新链路与签名发布

1. 高云普通更新走上一节的接口，更新渠道设置不影响公司分配版本。原 YAML 更新流程保留给独立配置的强更策略使用。若要启用该流程，先接管更新源：当前生产域名仍是 `https://download.deepseek.com`；须让[打包内置地址](apps/desktop-publisher/src/desktop-auto-update-environment.mjs)和[发布配置校验](apps/desktop-publisher/src/desktop-publish-config.ts)统一使用高云自己的 HTTPS 下载域名，同时配置存储、签名凭据和对应环境的强更策略地址。**仅更换上传地址不会改变已安装客户端的更新源。**
2. macOS 正式包需要 Developer ID 签名和 Apple 公证，Windows 正式包需要代码签名。先手动分发一版接入高云更新源的签名包，再发布一个更高版本，验证应用内升级。已安装的无签名测试包不能自动切换到这条链路。
3. 产品版本、部署环境和更新渠道独立管理。`test` / `production` 选择环境，`stable` / `develop` / `nightly` 选择更新人群。高云普通用户的 `stable` 建议只发布已验收的正式版。测试构建可传 `--build-version`，例如产品基线 `0.2.3-rc.1` 对应 `0.2.3-rc.1.20261218.1`；同一组升级测试沿用 `DOWNLOAD_TEST_RELEASE_ID`。正式发布按产品版本打包，不传 `--build-version`。打包前先确认最终版本。

以下是仓库现有入口，**仅在高云更新源、签名和发布环境配置完成后**，在对应目标平台执行配对命令。打包和上传是两个步骤，上传前先验收产物：

| 构建目标 | 签名打包 | 发布更新产物和清单 |
| --- | --- | --- |
| macOS Apple Silicon | `pnpm run package:desktop:mac:arm64` | `pnpm run upload:mac:arm64` |
| macOS Intel | `pnpm run package:desktop:mac:x64` | `pnpm run upload:mac:x64` |
| Windows x64 | `pnpm run package:desktop:win:x64` | `pnpm run upload:win:x64` |

macOS 首次安装用 `.dmg`、应用内更新用 `.zip`；Windows 首次安装和应用内更新都用 `.exe`。发布时先上传版本化文件和对应的 `blockmap`，再更新渠道 YAML（如 `stable-mac.yml`、`stable.yml`）。`upload:latest:*` 只更新官网固定下载地址，不会通知已安装客户端。验证用户能检查更新、下载并确认安装重启，再按 `10% → 30% → 100%` 放量。强更策略 `/api/v0/check_client_update` 独立于更新清单，建议在普通升级稳定后再启用强制拦截。

如果发现问题，可恢复上一版渠道清单，阻止更多旧客户端升级。已经安装问题版的客户端不会自动降级，应发布版本号更高的修正版。保留旧安装包、原更新清单和发布记录，便于核对远端并回退。

参考：[桌面版本规则](apps/desktop/packaging/README.zh.md#release-versions) · [桌面发布脚本](apps/desktop/publishing/README.zh.md#publish-feeds) · [CI 放量与回退](apps/desktop/publishing/ci/README.zh.md#rollout-and-website-publication)
