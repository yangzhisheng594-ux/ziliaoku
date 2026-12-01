# 生成录音端到端门禁用的中文语音样本（Windows 自带 SAPI，不需要联网）。
# 三句话之间留 8 秒 / 5 秒静音：门禁要在第一句说完后的静音里按「暂停」（假麦克风不会跟着暂停，
# 留够时间才不会把下一句切掉），并在第三句说到一半时按「结束」，验证最后半句也能落下来。
# 用法：powershell -NoProfile -File scripts\loop\make-tts-fixture.ps1 [-Out scripts\loop\fixtures\speech-e2e.wav]
param(
  [string]$Out = "$PSScriptRoot\fixtures\speech-e2e.wav",
  [string]$Voice = 'Microsoft Kangkang'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $picked = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -eq $Voice } | Select-Object -First 1
  if (-not $picked) { $picked = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1 }
  if (-not $picked) { throw '这台机器没有任何中文语音（SAPI），无法生成测试样本' }
  $synth.SelectVoice($picked.VoiceInfo.Name)
  $synth.Rate = 0
  $ssml = @'
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">
  水体富营养化的主要限制因子是氮和磷，其中磷往往是淡水水体的限制性营养元素。<break time="8000ms" />
  今天我们复习水域生态学第三章，溶解氧的垂直分层。<break time="5000ms" />
  下面这道题的答案是第二个。<break time="3000ms" />
</speak>
'@
  $dir = Split-Path -Parent $Out
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $synth.SetOutputToWaveFile($Out, $format)
  $synth.SpeakSsml($ssml)
  $synth.SetOutputToNull()
  $seconds = [Math]::Round((Get-Item $Out).Length / 32000, 1)
  Write-Output "voice=$($picked.VoiceInfo.Name) file=$Out seconds=$seconds"
} finally {
  $synth.Dispose()
}
