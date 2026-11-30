# Windows x64 发行

运行 `npm.cmd run release:windows` 在 `release` 构建 Windows x64 安装 EXE、便携 ZIP 和两者的 SHA-256。安装程序支持按当前用户安装、开始菜单快捷方式以及 Windows 应用列表卸载。安装过程包含离线运行所需文件。便携 ZIP 解压即用。

使用 PowerShell 核对发行值。

```powershell
Get-FileHash -Algorithm SHA256 .\release\AI-Usage-Monitor-2.1.1-windows-x64-setup.exe
Get-Content .\release\AI-Usage-Monitor-2.1.1-windows-x64-setup.exe.sha256
```

普通用户可解压到自己可读写的普通目录。主程序使用标准 Electron renderer sandbox。

升级前关闭旧程序。安装版与便携版使用同一个应用数据目录。卸载保留账本、语言和主题设置。安装包及主程序当前未签署 Authenticode。

英语界面在「设置 → 显示与隐私 → 界面语言」开启。应用会在设置内切换语言，并在下次打开时继续使用已保存的语言。

源码提交与发行附件分开。Git 只跟踪源码、构建配置、测试和使用说明。发布 `v2.1.1` 时可在 GitHub Release 附上安装 EXE、便携 ZIP 和对应的两个 `.sha256` 文件。
