<#
  dsh-talk 自定义重启脚本示例（配置项 restartScript 用）

  想换成自己的重启脚本：复制本文件改名，改好你的关闭/拉起逻辑，再把路径填进配置 restartScript。
  不配 restartScript 时插件用自带脚本 src\extend\restart-dsh.ps1（已实现延迟、优雅退出/强杀、拉起、校验）。

  插件固定这样调用你的脚本（这 4 个参数必须接受）：
    powershell -NoProfile -ExecutionPolicy Bypass -File <脚本> -Delay <秒> -Exe <DSH NEXT.exe> [-Force] [-Config <JSON 路径>]
    -Delay   多少秒后再动手（计时从 restart_dsh 调用那一刻开始）
    -Exe     DSH NEXT.exe 路径（插件传当前 DSH 进程 exe，或 restartExe 配置）
    -Force   直接强杀（不加就是优雅关闭）
    -Config  JSON 配置路径（restartConfigFile 配了才传；字段示例见 config\restart-dsh.example.json）

  插件侧照常生效（不依赖脚本实现）：resume 纸条、deliverSid 投递目标、params 一次性参数文件、startScripts（DSH 起来后由插件拉起）。
  注册在脚本自己实现的（不写就没有）：延迟等待、关闭 DSH、重新拉起 DSH、postStart、重启后校验、退出码（0 正常 / 1 失败 / 2 未见 Host ready / 3 进了安全模式）。
#>
param(
  [int]$Delay = 0,
  [string]$Exe = '',
  [switch]$Force,
  [string]$Config = ''
)

if ($Delay -gt 0) { Start-Sleep -Seconds $Delay }

if ($Config -and (Test-Path $Config)) {
  $cfg = Get-Content $Config -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $Exe -and $cfg.exe) { $Exe = [string]$cfg.exe }
}
if (-not $Exe -or -not (Test-Path $Exe)) {
  Write-Error 'restart-dsh.example：缺少 DSH NEXT.exe 路径（-Exe 或配置 exe）'
  exit 1
}

# TODO 1：关闭当前 DSH 进程（-Force 强杀；否则优雅关闭，超时中止）
# TODO 2：重新拉起 DSH：Start-Process $Exe
# TODO 3（可选）：重启后校验 Host ready / safeMode；按 -Config 里的 postStart 拉起伴生进程
Write-Host 'restart-dsh.example：这是示例骨架，请复制后填上自己的关闭/拉起逻辑'
exit 0
