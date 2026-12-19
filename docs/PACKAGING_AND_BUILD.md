# MioWire 包体瘦身与构建加速

参考 `miovid` 的单次编译瘦身方案，MioWire 不再依赖默认全量开启 18 个 feature 的 `nsh package` 构建路径，而是通过 `.nsh/pruned-runner/` 自包含 workspace 按需裁剪 NSH runner 与 `nsh/base` 组件集合，并统一 `quickjs-jit` 版本避免双份 QuickJS C 库编译。

## 1. 核心优化项

1. **统一 `quickjs-jit` 到 `=0.15.1`**：与 NSH `0.10.1` 完全一致，消除 `0.14.2` + `0.15.1` 双份 QuickJS 编译与链接开销。
2. **裁剪 `nsh-*-app` features**：
   - Windows（6/18）：`["js", "editor", "highlight", "updater", "net", "webp"]`
   - Linux（6/18）：`["js", "editor", "highlight", "updater", "net", "webp"]`
   - macOS（4/14）：`["js", "editor", "highlight", "updater"]`
   - 裁掉 `shader`（移除 `wgpu`/`naga`/21.42 MB `dxcompiler.dll`）、`svg`（移除 `resvg`/`usvg`/`tiny-skia`/`harfrust`/`fontdb`）、`webview`、`media`、`math`、`term`、`rich-editor`、`emoji-picker`、`plot`、`crypto`、`zlib`、`websocket`。
3. **裁剪 `nsh_base::registry_of`（8 个 part）**：
   - 仅注册 MioWire 实际使用的：`core`, `menu`, `overlays`, `select`, `tree`, `editor`, `data_table`, `resizable`。
   - `nsh-base` 使用 `default-features = false, features = ["editor", "highlight"]`。
4. **单次编译 ThinLTO Profile**：
   - `[profile.runner]`：`inherits = "release"`、`opt-level = "s"`、`lto = "thin"`、`codegen-units = 4`、`panic = "abort"`、`debug = 0`、`strip = "symbols"`。
   - `[profile.runner.build-override]`：`strip = "none"`。
5. **剔除多余前端产物**：`nsh build --release` 后删除 `bundle.js` 与 `bundle.js.map`，仅保留 `bundle.nshc`、`app.json`、`capabilities.json`、`assets/`。
6. **兼容全局 Cargo `target-dir`**：`scripts/release-windows.ps1` 通过 `--message-format=json-render-diagnostics` 解析真实产物路径。

## 2. 本地常用构建命令

### Windows 快速更新可执行文件（推荐本地开发验证）
```powershell
pwsh -File scripts/release-windows.ps1 -ExeOnly
```
产物位于 `dist\MioWire\MioWire.exe`（附带 `bin\{miowire-daemon.exe, WinDivert.dll, WinDivert64.sys}` 与 `nsh\`）。

### Windows 强制重编 daemon + 生成完整 ZIP 与 Inno 安装包
```powershell
pwsh -File scripts/release-windows.ps1 -RebuildDaemon -SkipManifest
```

### macOS / Linux 瘦身打包
```bash
bash scripts/build-macos-app.sh dist/MioWire.app arm64
bash scripts/build-linux-stage.sh dist/MioWire release/MioWire-linux-x86_64.tar.gz
```
