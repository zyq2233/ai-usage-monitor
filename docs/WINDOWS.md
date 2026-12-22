# Windows x64 发行

运行 `npm.cmd run release:windows` 在 `release` 构建 Windows x64 安装 EXE、便携 ZIP 和两者的 SHA-256。安装程序支持按当前用户安装、开始菜单快捷方式以及 Windows 应用列表卸载。安装过程包含离线运行所需文件。便携 ZIP 解压即用。

使用 PowerShell 核对发行值。

```powershell
Get-FileHash -Algorithm SHA256 .\release\AI-Usage-Monitor-2.3.1-windows-x64-setup.exe
Get-Content .\release\AI-Usage-Monitor-2.3.1-windows-x64-setup.exe.sha256
```

普通用户可解压到自己可读写的普通目录。主程序使用标准 Electron renderer sandbox。

升级前在「设置 → 备份与恢复」创建备份，再关闭旧程序。2.3.1 沿用 2.3.0 的账本格式。安装版与便携版使用同一个应用数据目录。卸载保留账本、语言和主题设置。安装包及主程序当前未签署 Authenticode。

英语界面在「设置 → 显示与隐私 → 界面语言」开启。应用会在设置内切换语言，并在下次打开时继续使用已保存的语言。

发布前在项目根目录运行验收命令。桌面流程使用独立测试账本，公开价格和汇率的在线验证需要能访问相应站点。

```powershell
pwsh -File scripts/verify-windows.ps1 -Archive .\release\AI-Usage-Monitor-2.3.1-windows-x64.zip
pwsh -File scripts/verify-installer.ps1 -Setup .\release\AI-Usage-Monitor-2.3.1-windows-x64-setup.exe
```

便携包检查覆盖 SHA-256、可执行文件图标、无调试器启动、CLI、空闲网络采样和桌面操作。安装包检查会提取文件，核对安装器及主程序内的九种图标尺寸，再运行语言、主题和离线开关测试。提取验证不会改写 Windows 的安装记录。

源码提交与发行附件分开。Git 只跟踪源码、构建配置、测试和使用说明。发布 `v2.3.1` 时可在 GitHub Release 附上安装 EXE、便携 ZIP 和对应的两个 `.sha256` 文件。
