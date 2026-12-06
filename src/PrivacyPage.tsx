import { ChevronLeft, ShieldCheck } from 'lucide-react'
import './Privacy.css'

/**
 * 隐私政策与录音用途告知。
 *
 * 1.0 要上架，这段必须写清楚且与代码一致：没有账号、没有云、没有统计 SDK，
 * 资料与录音只在本机。文案里的每一条都能在代码里对上，不留「可能」「或许」。
 */
export function PrivacyPage({ onBack }: { onBack: () => void }) {
  return <section className="privacy-page">
    <div className="privacy-head">
      <button className="icon-button" aria-label="返回" onClick={onBack}><ChevronLeft size={20} /></button>
      <b>隐私政策</b>
      <span className="privacy-version">v1.0.0 · 2026-12-06</span>
    </div>

    <div className="privacy-hero">
      <ShieldCheck size={26} />
      <div>
        <b>一句话说明</b>
        <p>资料哭是本地应用。没有账号、没有云同步，你的资料、录音、笔记和答题记录都只存在这台设备上，我们看不到，也不会上传。</p>
      </div>
    </div>

    <div className="privacy-section">
      <h2>1. 我们收集哪些信息</h2>
      <p>不收集。应用没有注册登录、没有埋点统计、没有广告 SDK，也不接入任何第三方分析服务。</p>
      <p>以下内容只写入本机存储，不会离开设备：</p>
      <ul>
        <li>你导入的资料文件（PDF、图片、TXT、Markdown、CSV 等）</li>
        <li>课堂录音的音频文件与实时转写文稿</li>
        <li>笔记、批注、书架分类、阅读进度</li>
        <li>真题作答记录、错题本、收藏与复习标记</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>2. 数据存在哪里</h2>
      <p>电脑端：索引与元数据存在 <code>%APPDATA%\com.ziliaoku.app</code>，资料原文件存在 <code>%LOCALAPPDATA%\com.ziliaoku.app</code>。</p>
      <p>手机端：全部存在应用私有目录，其他应用无法读取。</p>
      <p>卸载应用或在应用内删除资料、录音，对应文件会被物理删除。</p>
    </div>

    <div className="privacy-section">
      <h2>3. 录音用途告知</h2>
      <p><b>用途只有一个：把老师讲课的声音转成文字，方便你回看和复习。</b></p>
      <ul>
        <li>语音识别在本机完成（sherpa-onnx 离线引擎），<b>音频不会上传到任何服务器</b>，断网也能用</li>
        <li>录音开始后，通知栏会显示「正在录音」，你可以随时在应用内停止</li>
        <li>录音文件默认保存在本机，只有你主动导出或分享时才会离开设备</li>
        <li>删除一条录音，会同时删除它的音频、文稿和分说话人数据</li>
      </ul>
      <p>请只录制你有权录制的内容；课堂录音前建议征得老师同意，遵守学校规定。</p>
    </div>

    <div className="privacy-section">
      <h2>4. 各项权限用来做什么</h2>
      <ul>
        <li><b>麦克风</b>：课堂录音与本地转写。不录音时不采集</li>
        <li><b>文件访问</b>：导入你选择的资料；不主动扫描无关文件</li>
        <li><b>显示在其他应用上层</b>：把实时字幕悬浮在雨课堂、微信、浏览器之上。仅在你手动开启后生效</li>
        <li><b>通知</b>：展示录音状态，让你知道麦克风正在工作</li>
        <li><b>忽略电池优化</b>：锁屏或切到其他应用时录音不被系统中断。只在你在应用内点击引导后跳转系统设置</li>
      </ul>
      <p>所有权限都可以在系统设置里随时关闭，关闭后对应功能不可用，其他功能不受影响。</p>
    </div>

    <div className="privacy-section">
      <h2>5. 网络访问</h2>
      <p>应用只与本机内部的识别服务通信（127.0.0.1 本机回环地址），不向外部服务器发送任何内容。</p>
      <p>1.0 没有云同步、没有在线题库、没有 AI 生成，也不存在「上传后返回答案」的链路。</p>
    </div>

    <div className="privacy-section">
      <h2>6. 你的控制权</h2>
      <ul>
        <li>随时删除任意资料、录音、笔记、答题记录</li>
        <li>随时关闭麦克风、文件、悬浮窗、通知权限</li>
        <li>卸载应用即清空全部本机数据，无需申请</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>7. 未成年人</h2>
      <p>本应用面向高校学生，不面向 13 岁以下儿童，也不会有意收集儿童信息。</p>
    </div>

    <div className="privacy-section">
      <h2>8. 政策变更</h2>
      <p>若后续版本新增云同步等能力，会在更新说明中明确告知并重新征得同意，不会静默改变数据流向。</p>
    </div>

    <div className="privacy-section">
      <h2>9. 联系我们</h2>
      <p>对本政策有疑问，可通过应用商店的开发者联系方式或项目仓库 Issues 反馈。</p>
    </div>

    <p className="privacy-foot">本政策自 2026-12-06 起生效，适用于资料哭 1.0.0 及后续版本。</p>
  </section>
}
