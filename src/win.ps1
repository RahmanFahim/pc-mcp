param([Parameter(Mandatory)][string]$Action)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$a = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json

function Stamp($d) { if ($d) { ([datetime]$d).ToString('yyyy-MM-dd HH:mm:ss') } }

function Import-User32 {
  Add-Type -Namespace PcMcp -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool LockWorkStation();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
'@
}

function Import-Audio {
  Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int a(); int b(); int c(); int d();
  int SetMasterVolumeLevelScalar(float l, Guid g); int e();
  int GetMasterVolumeLevelScalar(out float l); int f(); int g(); int h(); int i();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, Guid g); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int a(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
public static class PcMcpAudio {
  static IAudioEndpointVolume V() {
    IMMDevice d; Marshal.ThrowExceptionForHR(((IMMDeviceEnumerator)new MMDeviceEnumerator()).GetDefaultAudioEndpoint(0, 1, out d));
    Guid id = typeof(IAudioEndpointVolume).GUID; object o; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static float Get() { float l; Marshal.ThrowExceptionForHR(V().GetMasterVolumeLevelScalar(out l)); return l; }
  public static void Set(float l) { Marshal.ThrowExceptionForHR(V().SetMasterVolumeLevelScalar(l, Guid.Empty)); }
  public static bool Muted() { bool m; Marshal.ThrowExceptionForHR(V().GetMute(out m)); return m; }
  public static void Mute(bool m) { Marshal.ThrowExceptionForHR(V().SetMute(m, Guid.Empty)); }
}
'@
}

function Find-Window($id) {
  $p = Get-Process -Id $id
  if ($p.MainWindowHandle -eq 0) { throw "Process $id has no window" }
  $p
}

$actions = @{
  system_info = {
    $os = Get-CimInstance Win32_OperatingSystem; $cs = Get-CimInstance Win32_ComputerSystem
    $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
    $bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
    @{
      windows = "$($os.Caption) ($($os.Version))"; last_boot = Stamp $os.LastBootUpTime
      model = "$($cs.Manufacturer) $($cs.Model)"; cpu = $cpu.Name.Trim(); cpu_load_percent = $cpu.LoadPercentage
      memory_gb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1); memory_free_gb = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
      gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object Name)
      battery_percent = $(if ($bat) { $bat.EstimatedChargeRemaining })
      drives = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { @{ drive = $_.DeviceID; size_gb = [math]::Round($_.Size / 1GB, 1); free_gb = [math]::Round($_.FreeSpace / 1GB, 1) } })
    }
  }
  processes = {
    $sort = if ($a.sort -eq 'cpu') { 'CPU' } else { 'WorkingSet64' }
    $all = Get-Process | Where-Object { -not $a.name -or $_.ProcessName.IndexOf($a.name, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
    @($all | Sort-Object $sort -Descending | Select-Object -First $a.limit | ForEach-Object {
      @{ pid = $_.Id; name = $_.ProcessName; memory_mb = [math]::Round($_.WorkingSet64 / 1MB); cpu_seconds = $(if ($null -ne $_.CPU) { [math]::Round($_.CPU, 1) }); window = $_.MainWindowTitle } })
  }
  kill = {
    $p = Get-Process -Id $a.pid
    if ($p.ProcessName -ne ($a.name -replace '\.exe$', '')) { throw "PID $($a.pid) is $($p.ProcessName), not $($a.name)" }
    if ($p.ProcessName -in 'System', 'Idle', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'smss', 'svchost', 'dwm', 'Registry', 'MsMpEng') { throw "$($p.ProcessName) is a core Windows process" }
    Stop-Process -InputObject $p -Force; @{ stopped = $p.ProcessName; pid = $a.pid }
  }
  network = {
    $names = @{}; Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }
    @{
      adapters = @(Get-NetIPConfiguration | Where-Object { $_.NetAdapter.Status -eq 'Up' } | ForEach-Object {
        @{ name = $_.InterfaceAlias; network = $_.NetProfile.Name; ipv4 = @($_.IPv4Address | ForEach-Object IPAddress); gateway = @($_.IPv4DefaultGateway | ForEach-Object NextHop); dns = @($_.DNSServer | ForEach-Object ServerAddresses) } })
      listening = @(Get-NetTCPConnection -State Listen | Sort-Object LocalPort, OwningProcess -Unique | ForEach-Object {
        @{ port = $_.LocalPort; address = $_.LocalAddress; pid = $_.OwningProcess; process = $names[[int]$_.OwningProcess] } })
    }
  }
  services = {
    @(Get-CimInstance Win32_Service | Where-Object { (-not $a.name -or "$($_.Name) $($_.DisplayName)".IndexOf($a.name, [StringComparison]::OrdinalIgnoreCase) -ge 0) -and ($a.state -eq 'all' -or $_.State -eq $a.state) } |
      Sort-Object Name | ForEach-Object { @{ name = $_.Name; title = $_.DisplayName; state = $_.State; start = $_.StartMode } })
  }
  service_control = {
    $s = @(Get-Service | Where-Object Name -eq $a.name); if (-not $s) { throw "No service named $($a.name)" }
    switch ($a.action) { start { Start-Service -InputObject $s[0] } stop { Stop-Service -InputObject $s[0] } restart { Restart-Service -InputObject $s[0] } }
    $s[0].Refresh(); @{ name = $s[0].Name; state = "$($s[0].Status)" }
  }
  events = {
    $levels = if ($a.level -eq 'error') { 1, 2 } else { 1, 2, 3 }
    @(Get-WinEvent -FilterHashtable @{ LogName = $a.log; Level = $levels; StartTime = (Get-Date).AddHours(-$a.hours) } -MaxEvents $a.limit -ErrorAction SilentlyContinue | ForEach-Object {
      $m = "$($_.Message)"; @{ time = Stamp $_.TimeCreated; source = $_.ProviderName; id = $_.Id; level = $_.LevelDisplayName; message = $m.Substring(0, [math]::Min(500, $m.Length)) } })
  }
  startup = {
    @{
      programs = @(Get-CimInstance Win32_StartupCommand | ForEach-Object { @{ name = $_.Name; command = $_.Command; location = $_.Location } })
      tasks = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' } | ForEach-Object { @{ name = $_.TaskName; path = $_.TaskPath; state = "$($_.State)"; runs = @($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)".Trim() }) } })
    }
  }
  installed = {
    $keys = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
    @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and (-not $a.name -or $_.DisplayName.IndexOf($a.name, [StringComparison]::OrdinalIgnoreCase) -ge 0) } |
      Sort-Object DisplayName -Unique | ForEach-Object { @{ name = $_.DisplayName; version = "$($_.DisplayVersion)"; publisher = "$($_.Publisher)"; size_mb = $(if ($_.EstimatedSize) { [math]::Round($_.EstimatedSize / 1024) }) } })
  }
  open_app = {
    $apps = @(Get-StartApps | Where-Object { $_.Name.IndexOf($a.name, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
    $exact = @($apps | Where-Object Name -eq $a.name); if ($exact) { $apps = @($exact[0]) }
    if (-not $apps) { throw "No Start menu app matches '$($a.name)'" }
    if ($apps.Count -gt 1) { throw "Several apps match; use the exact name: $(($apps | Select-Object -First 15 | ForEach-Object Name) -join ', ')" }
    Start-Process explorer.exe "shell:AppsFolder\$($apps[0].AppID)"; @{ opened = $apps[0].Name }
  }
  open_path = { Invoke-Item -LiteralPath $a.path; @{ opened = $a.path } }
  open_url = { Start-Process -FilePath $a.url; @{ opened = $a.url } }
  windows = {
    Import-User32; $fg = [PcMcp.U]::GetForegroundWindow()
    @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { @{ pid = $_.Id; app = $_.ProcessName; title = $_.MainWindowTitle; active = ($_.MainWindowHandle -eq $fg); minimized = [PcMcp.U]::IsIconic($_.MainWindowHandle) } })
  }
  window_control = {
    Import-User32; $p = Find-Window $a.pid; $h = $p.MainWindowHandle; $done = $true
    switch ($a.action) {
      focus { if ([PcMcp.U]::IsIconic($h)) { [void][PcMcp.U]::ShowWindowAsync($h, 9) }; [void](New-Object -ComObject WScript.Shell).AppActivate($p.Id); [void][PcMcp.U]::SetForegroundWindow($h); Start-Sleep -Milliseconds 200; $done = [PcMcp.U]::GetForegroundWindow() -eq $h }
      minimize { [void][PcMcp.U]::ShowWindowAsync($h, 6) }
      maximize { [void][PcMcp.U]::ShowWindowAsync($h, 3) }
      restore { [void][PcMcp.U]::ShowWindowAsync($h, 9) }
      close { $done = $p.CloseMainWindow() }
    }
    if (-not $done) { throw "Windows refused to $($a.action) that window" }
    @{ app = $p.ProcessName; action = $a.action }
  }
  screenshot = {
    Import-User32; [void][PcMcp.U]::SetProcessDPIAware()
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = if ($a.all_screens) { [Windows.Forms.SystemInformation]::VirtualScreen } else { [Windows.Forms.Screen]::PrimaryScreen.Bounds }
    $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $g.Dispose()
    $scale = [math]::Min([double]1, [double]$a.max_width / $b.Width)
    if ($scale -lt 1) { $small = New-Object Drawing.Bitmap $bmp, ([int]($b.Width * $scale)), ([int]($b.Height * $scale)); $bmp.Dispose(); $bmp = $small }
    $ms = New-Object IO.MemoryStream; $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
    @{ png = [Convert]::ToBase64String($ms.ToArray()); width = $bmp.Width; height = $bmp.Height; screen_x = $b.X; screen_y = $b.Y; scale = $scale }
  }
  clipboard_get = { @{ text = [string](Get-Clipboard -Raw -Format Text) } }
  clipboard_set = { Set-Clipboard -Value $a.text; @{ characters = $a.text.Length } }
  volume = {
    Import-Audio
    if ($null -ne $a.level) { [PcMcpAudio]::Set([float]$a.level / 100) }
    if ($null -ne $a.muted) { [PcMcpAudio]::Mute($a.muted) }
    @{ level = [int][math]::Round([PcMcpAudio]::Get() * 100); muted = [PcMcpAudio]::Muted() }
  }
  media = {
    Import-User32; $k = @{ play_pause = 0xB3; next = 0xB0; previous = 0xB1; stop = 0xB2 }[$a.key]
    [PcMcp.U]::keybd_event($k, 0, 1, [UIntPtr]::Zero); [PcMcp.U]::keybd_event($k, 0, 3, [UIntPtr]::Zero); @{ pressed = $a.key }
  }
  brightness = {
    $m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $m) { throw 'This display does not support software brightness control' }
    if ($null -ne $a.level) { Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1 | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$a.level } | Out-Null; @{ level = $a.level } } else { @{ level = $m.CurrentBrightness } }
  }
  notify = {
    [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $t = $x.GetElementsByTagName('text'); [void]$t.Item(0).AppendChild($x.CreateTextNode($a.title)); [void]$t.Item(1).AppendChild($x.CreateTextNode($a.message))
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show((New-Object Windows.UI.Notifications.ToastNotification $x))
    @{ shown = $true }
  }
  speak = { Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak($a.text); @{ spoken = $true } }
  lock = { Import-User32; if (-not [PcMcp.U]::LockWorkStation()) { throw 'Could not lock' }; @{ locked = $true } }
  recycle = {
    Add-Type -AssemblyName Microsoft.VisualBasic
    $item = Get-Item -LiteralPath $a.path -Force
    if ($item.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($a.path, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($a.path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
    @{ recycled = $a.path }
  }
  zip = { Compress-Archive -LiteralPath @($a.paths) -DestinationPath $a.destination; @{ created = $a.destination } }
  unzip = { Expand-Archive -LiteralPath $a.path -DestinationPath $a.destination; @{ extracted_to = $a.destination } }
  type_text = {
    Add-Type -AssemblyName System.Windows.Forms; Import-User32; $p = Find-Window $a.pid
    if ([PcMcp.U]::GetForegroundWindow() -ne $p.MainWindowHandle) { throw 'That window is not in front; use window_control focus first' }
    $keys = if ($a.keys) { $a.keys } else { ($a.text -replace '[+^%~(){}\[\]]', '{$0}') -replace "`r?`n", '{ENTER}' }
    [Windows.Forms.SendKeys]::SendWait($keys); @{ sent_to = $p.ProcessName }
  }
  mouse = {
    Import-User32; [void][PcMcp.U]::SetProcessDPIAware()
    if (-not [PcMcp.U]::SetCursorPos($a.x, $a.y)) { throw 'Could not move the pointer' }
    Start-Sleep -Milliseconds 50; $z = [UIntPtr]::Zero
    switch ($a.action) {
      click { [PcMcp.U]::mouse_event(2, 0, 0, 0, $z); [PcMcp.U]::mouse_event(4, 0, 0, 0, $z) }
      double_click { 1..2 | ForEach-Object { [PcMcp.U]::mouse_event(2, 0, 0, 0, $z); [PcMcp.U]::mouse_event(4, 0, 0, 0, $z) } }
      right_click { [PcMcp.U]::mouse_event(8, 0, 0, 0, $z); [PcMcp.U]::mouse_event(16, 0, 0, 0, $z) }
      scroll { [PcMcp.U]::mouse_event(2048, 0, 0, 120 * $a.scroll, $z) }
    }
    @{ action = $a.action; x = $a.x; y = $a.y }
  }
}

try {
  if (-not $actions.ContainsKey($Action)) { throw "Unknown action $Action" }
  $data = & $actions[$Action]
  [Console]::Out.Write((ConvertTo-Json -InputObject @{ ok = $true; data = $data } -Depth 8 -Compress))
} catch {
  [Console]::Out.Write((ConvertTo-Json -InputObject @{ ok = $false; error = "$($_.Exception.Message)" } -Compress))
}
