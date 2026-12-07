import { useState } from 'react'
import { ChevronLeft, ShieldCheck, BookOpen } from 'lucide-react'
import './Privacy.css'

/**
 * 隐私政策 + 使用说明（同页两个标签）。
 *
 * 写作原则：不用法律套话，用大白话把「谁在管、收什么、存哪、怎么删」说清楚。
 * 每一条都要能在代码里对上，不留「可能」「或许」。
 * 联系方式必须是真实可用的：公众号 + 邮箱 + 仓库，不写「应用商店开发者页面」这种还没上架的占位。
 */

const CONTACT_EMAIL = '1562602410@qq.com'
const CONTACT_WECHAT_OFFICIAL = '狮山百事通'
const CONTACT_REPO = 'github.com/yangzhisheng594-ux/ziliaoku'

export function PrivacyPage({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<'privacy' | 'guide'>('privacy')
  return <section className="privacy-page">
    <div className="privacy-head">
      <button className="icon-button" aria-label="返回" onClick={onBack}><ChevronLeft size={20} /></button>
      <b>{tab === 'privacy' ? '隐私政策' : '使用说明'}</b>
      <span className="privacy-version">v{__APP_VERSION__} · 2026-12-08</span>
    </div>

    <div className="privacy-tabs">
      <button className={tab === 'privacy' ? 'active' : ''} onClick={() => setTab('privacy')}>隐私政策</button>
      <button className={tab === 'guide' ? 'active' : ''} onClick={() => setTab('guide')}>怎么用</button>
    </div>

    {tab === 'privacy' ? <PrivacyBody /> : <GuideBody />}
  </section>
}

function PrivacyBody() {
  return <>
    <div className="privacy-hero">
      <ShieldCheck size={26} />
      <div>
        <b>一句话</b>
        <p>资料哭是个纯本地 App。没有账号、没有云、没有统计，你的资料、录音、笔记、答题记录都只躺在这台设备上。我们看不到，也拿不走。</p>
      </div>
    </div>

    <div className="privacy-section">
      <h2>1. 谁在管你的数据</h2>
      <ul>
        <li><b>谁做的</b>：友友校园 · 杨志胜（个人开发者，没有公司主体）</li>
        <li><b>公众号</b>：{CONTACT_WECHAT_OFFICIAL}（后台留言就能找到我）</li>
        <li><b>邮箱</b>：{CONTACT_EMAIL}（投诉、要数据、正式申请都发这里）</li>
        <li><b>代码仓库</b>：{CONTACT_REPO}（提 Issue 也可以）</li>
        <li><b>拿你的数据干什么</b>：什么都不干——所有处理都在你手机上完成，不上传</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>2. 我们收什么</h2>
      <p><b>什么都不收。</b>没有注册登录，没有埋点，没有广告 SDK，也没接任何第三方统计。</p>
      <p>下面这些只写进本机，不会离开这台设备：</p>
      <ul>
        <li>你导入的资料（PDF、图片、TXT、Markdown、CSV 等）</li>
        <li>录音文件、实时转写出来的文字</li>
        <li>笔记、书架分类、阅读进度</li>
        <li>真题作答记录、错题本、收藏</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>3. 存在哪、存多久</h2>
      <p><b>手机</b>：全在应用私有目录里，别的 App 读不到。</p>
      <p><b>电脑</b>：索引和元数据在 <code>%APPDATA%\com.ziliaoku.app</code>，原文件在 <code>%LOCALAPPDATA%\com.ziliaoku.app</code>。</p>
      <p><b>存多久</b>：不会自动过期。你自己删、或者卸载 App 才会没。扔进「最近删除」的东西还在占地方，清空之后才真的从磁盘上抹掉。</p>
    </div>

    <div className="privacy-section">
      <h2>4. 录音是拿来干嘛的</h2>
      <p><b>就一件事：把老师讲课的声音转成文字，方便你回看。</b></p>
      <ul>
        <li>语音识别在手机上跑（sherpa-onnx 离线引擎），<b>音频不上传</b>，断网也能用</li>
        <li>录音时通知栏会挂着「正在录音」，随时能在 App 里停</li>
        <li>录音文件默认存在本机，只有你自己导出或分享才离开手机</li>
        <li>删一条录音，它的音频、文字、分说话人数据一起删</li>
      </ul>
      <p>只录你有权录的东西。课堂录音建议先跟老师打个招呼，遵守学校规定。</p>
    </div>

    <div className="privacy-section">
      <h2>5. 要哪些权限，各自干嘛</h2>
      <ul>
        <li><b>麦克风</b>：录音和本机转写。不录的时候不采</li>
        <li><b>文件</b>：读你亲手选的那些文件，不会偷偷扫别的</li>
        <li><b>悬浮在其他应用上层</b>：把字幕盖在雨课堂、微信、浏览器上面。只有你手动开了才生效</li>
        <li><b>通知</b>：显示录音状态，让你知道麦克风在干活</li>
        <li><b>忽略电池优化</b>：锁屏或切到别的 App 时录音别被系统掐断。只有你同意后才跳系统设置</li>
      </ul>
      <p>这些权限随时能在系统设置里关。关了只影响对应功能，别的照常用。</p>
    </div>

    <div className="privacy-section">
      <h2>6. 会不会给别人</h2>
      <p><b>不会。</b>不共享、不转让、不公开、不跨境，也没有自动化决策那一套。</p>
      <p>App 只跟本机的识别服务说话（127.0.0.1），不往外发任何东西。现在没有云同步、没有在线题库、没有 AI 生成，也就不存在「上传一下再返回答案」这种链路。</p>
    </div>

    <div className="privacy-section">
      <h2>7. 你能做什么</h2>
      <ul>
        <li><b>看、复制</b>：数据都在你设备上，文件管理器里直接能翻，App 里也能导出</li>
        <li><b>改</b>：重命名、改笔记、改资料信息，随手改</li>
        <li><b>删</b>：资料、录音、笔记、答题记录，想删哪个删哪个；卸载 App 等于全清</li>
        <li><b>撤回</b>：麦克风、文件、悬浮窗、通知，系统设置里随时关</li>
        <li><b>找我</b>：数据本来就不在我这，上面这些你自己就能做完。真有疑问，公众号或邮箱找我，15 个工作日内回</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>8. 未成年人</h2>
      <p>面向高校学生，不面向 13 岁以下小朋友，也不会故意去收小朋友的信息。</p>
    </div>

    <div className="privacy-section">
      <h2>9. 政策改了怎么办</h2>
      <p>以后要是加了云同步这类会碰数据的功能，会在更新说明里写明白、重新问你同意，不会偷偷改数据流向。实质变更时，版本号和日期一起更新。</p>
    </div>

    <div className="privacy-section">
      <h2>10. 怎么找我</h2>
      <p>公众号「{CONTACT_WECHAT_OFFICIAL}」后台留言，或发邮件到 {CONTACT_EMAIL}。仓库 Issue 也可以，但回复会慢一点。</p>
      <p className="privacy-foot">本政策自 2026-12-08 起生效，适用于资料哭 1.0 及以后所有版本。</p>
    </div>
  </>
}

function GuideBody() {
  return <>
    <div className="privacy-hero">
      <BookOpen size={26} />
      <div>
        <b>资料哭能帮你干什么</b>
        <p>把大学四年的资料、课、题塞进一个 App：资料随手翻，上课自动转文字，真题离线刷。全程不联网也能用。</p>
      </div>
    </div>

    <div className="privacy-section">
      <h2>第一次用，三步</h2>
      <div className="guide-step"><i>1</i><div><b>导入资料</b><p>书架页右上角「+」，选手机里的 PDF、图片、TXT、Word 都行。一次可以选多个。</p></div></div>
      <div className="guide-step"><i>2</i><div><b>分个书架</b><p>导入时能给资料挑个书架（比如「水产专业课」「英语四级」），以后找起来快。</p></div></div>
      <div className="guide-step"><i>3</i><div><b>点开就读</b><p>卡片点一下就打开，读到哪会自动记住，下次接着读。</p></div></div>
    </div>

    <div className="privacy-section">
      <h2>书架页怎么用</h2>
      <ul>
        <li><b>点卡片</b>：直接打开这份资料</li>
        <li><b>右上角 ⋯</b>：重命名、收藏、置顶、多选、删除</li>
        <li><b>长按卡片</b>：卡片顺序可以自己调，长按就是干这个的</li>
        <li><b>顶部切换</b>：书架 / 资料库 两个视图，按默认、进度、书名、分类排序</li>
        <li><b>多选</b>：进多选后点卡片打勾，底部会出现「全选 / 已选几份 / 退出 / 删除」</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>录音页怎么用</h2>
      <ul>
        <li>选场景（语音速记 / 多人会议 / 课堂录音 / 手机内录），点「开始录音」</li>
        <li>说话的时候文字会实时冒出来，全程在手机上转，不上传</li>
        <li>想标重点，点标记按钮，转写流里会插一面小旗，带时间码</li>
        <li>开「悬浮字幕」可以把正在说的话盖在雨课堂、微信上面</li>
        <li>录完自动存一条记录，点开能回看全文、导出成文字</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>真题页怎么用</h2>
      <ul>
        <li>按科目选套题，点「开始」就刷，答完当场出分和解析</li>
        <li>答错的自动进错题本，可以反复刷</li>
        <li>觉得有价值的题可以收藏，收藏的题能单独刷</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>「我」这一页</h2>
      <ul>
        <li><b>阅读时长</b>：每本书单独计时，点一行直接接着上次读</li>
        <li><b>在读 / 读完</b>：看进度，读完的自动归档</li>
        <li><b>笔记</b>：所有笔记汇总，能按资料筛</li>
        <li><b>最近删除</b>：删错的东西能捞回来，清空就真没了</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>资料存在哪，怎么备份</h2>
      <p>全在你手机的应用私有目录里。换手机前，在资料上长按或用 ⋯ 菜单里的导出，把重要文件导出来存网盘或电脑。</p>
      <p>卸载 App 会连同资料一起删掉，卸载前记得先导出。</p>
    </div>

    <div className="privacy-section">
      <h2>常见问题</h2>
      <ul>
        <li><b>PDF 打不开 / 白屏</b>：先确认文件没坏；加密 PDF 需要输密码。实在不行用「其他应用打开」外跳 WPS</li>
        <li><b>录音没声音</b>：检查麦克风权限有没有给，以及是不是被别的 App 占着</li>
        <li><b>字幕悬浮不出来</b>：需要在系统设置里给「显示在其他应用上层」权限，各家手机叫法不太一样</li>
        <li><b>录到一半断了</b>：切到后台太久可能被系统杀掉，建议录音时把 App 留在前台，或允许后台运行</li>
        <li><b>时长一直是 0</b>：只有真正打开资料在读的时候才计时</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>还有问题</h2>
      <p>公众号「{CONTACT_WECHAT_OFFICIAL}」留言，或邮件 {CONTACT_EMAIL}。</p>
    </div>
  </>
}
