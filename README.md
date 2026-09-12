# EyeEye 桌面 Agent

这个仓库的默认运行入口是 **Electron 桌面应用**。

在仓库根目录启动：

```bash
bun run dev
```

`bun start` 和 `bun run app` 是同一入口。也可以直接双击根目录的 `EyeEye.command`。
启动时先构建界面，再打开 EyeEye 原生窗口；本地后端由桌面进程管理。

当前演示数据可通过以下根目录命令打开：

```bash
EYEYE_DATA_DIR=data/demo \
EYEYE_DATABASE_PATH=data/demo/eyeye-demo.sqlite3 \
EYEYE_CAMERA_SOURCE=camera_mock \
bun run dev
```

`bun run app:fast` 跳过界面构建，直接打开已构建的桌面版本。
`bun run web` 和 `bun run backend` 仅供明确需要浏览器调试时使用，不是默认启动流程。
`.claude/launch.json` 不注册网页预览服务，避免将桌面应用的内部页面自动打开到浏览器。

核心代码位于根目录下的 `eyeye-agent/`；环境准备、数据与后端细节见 [开发文档](eyeye-agent/README.md)。
