import { useState } from 'react'
import { ChevronLeft, ShieldCheck, BookOpen } from 'lucide-react'
import './Privacy.css'

/**
 * 隐私政策与使用说明（同页两个标签）。
 *
 * 文体按标准行政文书处理：分条列项、条款用「本应用」「开发者」「用户」指称，
 * 不使用宣传语与口语化表达。每一条都要能在代码或系统行为里对上，不写「可能」「或许」。
 * 联系方式必须是真实可用的：公众号 + 邮箱 + 代码仓库。
 */

const CONTACT_EMAIL = '1562602410@qq.com'
const CONTACT_WECHAT_OFFICIAL = '狮山百事通'
const CONTACT_REPO = 'github.com/yangzhisheng594-ux/ziliaoku'
const CONTACT_DATE = '2026-12-08'

export function PrivacyPage({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<'privacy' | 'guide'>('privacy')
  return <section className="privacy-page">
    <div className="privacy-head">
      <button className="icon-button" aria-label="返回" onClick={onBack}><ChevronLeft size={20} /></button>
      <b>{tab === 'privacy' ? '隐私政策' : '使用说明'}</b>
      <span className="privacy-version">v{__APP_VERSION__}</span>
    </div>

    <div className="privacy-tabs">
      <button className={tab === 'privacy' ? 'active' : ''} onClick={() => setTab('privacy')}>隐私政策</button>
      <button className={tab === 'guide' ? 'active' : ''} onClick={() => setTab('guide')}>使用说明</button>
    </div>

    {tab === 'privacy' ? <PrivacyBody /> : <GuideBody />}
  </section>
}

function PrivacyBody() {
  return <>
    <div className="privacy-hero">
      <ShieldCheck size={26} />
      <div>
        <b>政策要点</b>
        <p>本应用为本地离线应用，不设账号体系，不设服务器，不向任何第三方传输用户数据。用户导入的资料、录音、转写文本、笔记及作答记录，均仅保存于用户本人设备之内。</p>
      </div>
    </div>

    <div className="privacy-section">
      <h2>一、总则</h2>
      <p>1. 本政策适用于移动应用「资料哭」（应用包名 com.ziliaoku.app，以下称「本应用」）。</p>
      <p>2. 本应用由友友校园·杨志胜（个人开发者，以下称「开发者」）独立开发并维护，无公司主体，无下属运营机构。</p>
      <p>3. 本政策依据《中华人民共和国个人信息保护法》《中华人民共和国网络安全法》及相关法律法规制定，用于说明本应用对用户信息的处理方式。</p>
      <p>4. 用户开始使用本应用，即视为已阅读并同意本政策。用户不同意本政策的，应停止使用并卸载本应用。</p>
    </div>

    <div className="privacy-section">
      <h2>二、个人信息处理者及联系方式</h2>
      <ul>
        <li><b>处理者名称</b>：友友校园·杨志胜（个人开发者）</li>
        <li><b>处理方式</b>：全部在用户设备本地完成，不设远程处理环节</li>
        <li><b>处理目的</b>：实现资料阅读、录音转写、题库练习等本应用已声明的功能</li>
        <li><b>微信公众号</b>：{CONTACT_WECHAT_OFFICIAL}</li>
        <li><b>电子邮箱</b>：{CONTACT_EMAIL}</li>
        <li><b>代码仓库</b>：{CONTACT_REPO}</li>
        <li><b>答复时限</b>：收到书面申请后 15 个工作日内答复</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>三、信息的收集范围</h2>
      <p>（一）本应用不收集个人信息。本应用未设注册登录，未包含埋点统计、广告投放及第三方分析组件，不存在向开发者或第三方回传数据的技术路径。</p>
      <p>（二）下列数据由用户在使用过程中自行产生，仅写入用户设备本地，不离开设备：</p>
      <ul>
        <li>用户导入的资料文件，含 PDF、图片、纯文本、Markdown、CSV、Office 文档等</li>
        <li>录音音频文件及本地语音识别生成的转写文本</li>
        <li>笔记内容、书架分类、阅读进度与阅读时长</li>
        <li>题库作答记录、错题记录与收藏记录</li>
      </ul>
      <p>（三）本应用提供两种文件访问方式：用户在系统文件选择器中选择文件时，仅读取所选文件；用户主动开启「所有文件访问权限」后，可在资料库中扫描设备文档，扫描上限为 800 个，仅在本机读取文件名、路径、大小和修改时间，用于导入资料，不读取文件内容、不上传。用户可随时在系统设置中关闭该权限。</p>
    </div>

    <div className="privacy-section">
      <h2>四、信息的存储</h2>
      <p>（一）移动端：上述数据均存放于应用私有目录，其他应用无访问权限。</p>
      <p>（二）桌面端：索引与元数据存放于 %APPDATA%\com.ziliaoku.app，原始文件存放于 %LOCALAPPDATA%\com.ziliaoku.app。</p>
      <p>（三）存储期限：数据不设自动过期机制，保存至用户主动删除、清空「最近删除」或卸载本应用为止。数据移入「最近删除」期间仍占用存储空间，清空后自磁盘删除。</p>
      <p>（四）本应用不进行数据出境，不在境外设立任何存储或处理设施。</p>
    </div>

    <div className="privacy-section">
      <h2>五、录音与语音转写</h2>
      <p>（一）录音功能用于将课堂讲授、会议发言等音频内容转为文字，供用户本人回看与整理，不作其他用途。</p>
      <p>（二）语音识别由设备本地引擎（sherpa-onnx）完成，音频数据不上传，无网络环境下亦可正常使用。</p>
      <p>（三）录音进行期间，系统通知栏持续显示录音状态，用户可随时在本应用内终止录音。</p>
      <p>（四）录音文件默认保存于本机，仅在用户主动导出或分享时离开设备。</p>
      <p>（五）用户删除一条录音记录时，与之对应的音频文件、转写文本及说话人分离数据一并删除。</p>
      <p>（六）用户应对录音行为本身承担合规责任。课堂及会议录音应事先取得相关方同意，并遵守所在学校或单位的管理规定。</p>
    </div>

    <div className="privacy-section">
      <h2>六、系统权限说明</h2>
      <ul>
        <li><b>麦克风</b>：用于录音及本地语音转写。非录音状态下不采集音频</li>
        <li><b>文件访问</b>：读取用户主动选择的文件；用户开启所有文件访问权限后，用于扫描设备文档并导入，只读元数据，不读内容</li>
        <li><b>显示在其他应用上层</b>：用于在其他应用界面显示实时字幕，仅在用户主动开启悬浮字幕后生效</li>
        <li><b>通知</b>：用于展示录音状态，提示用户麦克风处于工作状态</li>
        <li><b>忽略电池优化</b>：用于避免锁屏或切换应用时录音被系统中断，仅在用户确认后跳转系统设置</li>
      </ul>
      <p>上述权限均可由用户在系统设置中随时关闭。关闭后仅影响对应功能，不影响其他功能正常使用。</p>
    </div>

    <div className="privacy-section">
      <h2>七、对外提供、转让与公开披露</h2>
      <p>（一）本应用不向任何第三方共享、转让、公开披露用户数据。</p>
      <p>（二）本应用仅与本机回环地址（127.0.0.1）上的本地识别服务通信，不向外部网络地址发送数据。</p>
      <p>（三）本应用当前不含云同步、在线题库及联网生成功能，不存在数据上传后回传结果的链路。</p>
      <p>（四）本应用不进行自动化决策，不对用户进行画像或定向推送。</p>
    </div>

    <div className="privacy-section">
      <h2>八、用户权利</h2>
      <ul>
        <li><b>查阅与复制</b>：数据均存于用户设备，可通过文件管理器查看，亦可在本应用内导出</li>
        <li><b>更正</b>：可对资料名称、笔记内容及资料信息自行修改</li>
        <li><b>删除</b>：可删除资料、录音、笔记及作答记录；卸载本应用即清除全部本地数据</li>
        <li><b>撤回同意</b>：可在系统设置中关闭麦克风、文件、悬浮窗及通知权限</li>
        <li><b>提出申请</b>：可通过上述公众号或电子邮箱提出查阅、删除等书面申请，开发者于 15 个工作日内答复</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>九、未成年人保护</h2>
      <p>本应用面向高等院校在校学生，不面向未满十四周岁的未成年人，不主动收集未成年人信息。未成年人应在监护人指导下使用本应用。</p>
    </div>

    <div className="privacy-section">
      <h2>十、政策变更</h2>
      <p>（一）本应用后续如新增涉及数据处理的功能（如云同步），将在版本更新说明中载明，并重新取得用户同意后启用。</p>
      <p>（二）政策发生实质变更时，同步更新文末版本号与生效日期，不以静默方式变更数据处理方式。</p>
    </div>

    <div className="privacy-section">
      <h2>十一、生效与联系方式</h2>
      <p>本政策自 {CONTACT_DATE} 起生效，适用于资料哭 1.0 及以后各版本。</p>
      <p>联系渠道：微信公众号「{CONTACT_WECHAT_OFFICIAL}」后台留言；电子邮箱 {CONTACT_EMAIL}；亦可通过代码仓库 {CONTACT_REPO} 提交 Issue，回复时限略长于邮件。</p>
      <p className="privacy-foot">资料哭 · 友友校园 · 杨志胜 · 版本 v{__APP_VERSION__} · 生效日期 {CONTACT_DATE}</p>
    </div>
  </>
}

function GuideBody() {
  return <>
    <div className="privacy-hero">
      <BookOpen size={26} />
      <div>
        <b>应用简介</b>
        <p>资料哭 1.0 面向高校学生，资料阅读、课堂录音转写和题库练习都在本机完成，无需联网，也不用注册。</p>
      </div>
    </div>

    <div className="privacy-section">
      <h2>版本与规划</h2>
      <p><b>1.0</b>：无需联网、无需注册。资料导入与阅读、课表、离线录音转写、真题练习都能直接用，数据只存本机。</p>
      <p><b>2.0（规划中）</b>：账号登录、云端同步、通知与私信、在线题库与资料更新，以及微信公众号内容互通。</p>
      <p><b>3.0（规划中）</b>：悬浮字幕在线模型与自动翻译、AI 讲题与错题分析，以及更多校园协作能力。</p>
      
    </div>

    <div className="privacy-section">
      <h2>一、功能构成</h2>
      <p>本应用设四个主页面，功能划分如下：</p>
      <ul>
        <li><b>书架</b>：管理已导入的资料，顶部可切换「书架 / 资料库 / 真题」，支持封面、网格、列表视图、分类与排序</li>
        <li><b>课表</b>：周课表、手动添课与 .ics 导入</li>
        <li><b>录音</b>：课堂录音与本地实时转写，支持标记、悬浮字幕与文稿导出</li>
        <li><b>我</b>：阅读时长、在读与读完统计、笔记汇总、最近删除及本政策入口</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>二、首次使用流程</h2>
      <div className="guide-step"><i>1</i><div><b>导入资料</b><p>在书架页使用顶部工具栏的「+」新建入口，选取设备中的 PDF、图片、纯文本或 Office 文档，支持一次选取多个文件。</p></div></div>
      <div className="guide-step"><i>2</i><div><b>建立分类</b><p>导入时可为资料指定所属书架，如「水产专业课」「英语四级」，便于后续按类检索。</p></div></div>
      <div className="guide-step"><i>3</i><div><b>开始阅读</b><p>资料卡片即入口，按下即进入阅读界面。阅读器默认采用连续滚动版式，阅读位置与阅读时长自动记录，再次打开时回到上次位置。</p></div></div>
    </div>

    <div className="privacy-section">
      <h2>三、书架与资料库</h2>
      <ul>
        <li><b>打开资料</b>：资料卡片即入口，按下即进入阅读界面</li>
        <li><b>更多操作</b>：卡片右上角「⋯」提供重命名、收藏、置顶、多选、删除五项功能</li>
        <li><b>调整顺序</b>：长按卡片后可调整排列顺序，调整结果自动保存</li>
        <li><b>视图与排序</b>：页面顶部可在「书架」与「资料库」之间切换，并支持按默认、进度、书名、分类排序</li>
        <li><b>批量处理</b>：进入多选状态后可选择多份资料，页面底部提供全选、已选数量、退出与删除操作</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>四、阅读器</h2>
      <ul>
        <li><b>版式</b>：提供单页、双页、连续滚动三种版式，默认连续滚动，用户切换后自动记住所选版式</li>
        <li><b>批注</b>：提供高亮、手写、橡皮与撤销工具，批注按页保存，可在侧边栏集中查看</li>
        <li><b>笔记</b>：可分页记录笔记，亦可查看全文笔记汇总</li>
        <li><b>阅读进度</b>：底部显示阅读百分比，退出后自动保存进度与滚动位置</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>五、录音与转写</h2>
      <ul>
        <li>录音页提供语音速记、多人会议、课堂录音、手机内录四种场景，单次时长上限分别为 2 小时、5 小时、5 小时、5 小时</li>
        <li>录音过程中转写文本实时显示，语音识别在设备本地完成，不联网亦可使用</li>
        <li>记录重点可使用标记功能，标记按时间点插入转写文本流，并附带时间码</li>
        <li>悬浮字幕开启后可在其他应用界面显示实时字幕，需在系统设置中授予「显示在其他应用上层」权限</li>
        <li>录音结束后自动生成记录，可回看全文并导出为文本</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>六、真题练习</h2>
      <ul>
        <li>按科目选取套题后开始作答，提交后即时显示得分与解析</li>
        <li>答错题目自动归入错题本，可重复练习</li>
        <li>题目可加入收藏，收藏题目支持单独练习</li>
      </ul>
      <p><b>为什么用网盘</b>：真题原卷体积大、科目多，全部打包进安装包会让 App 越来越大，更新也慢。因此 App 内只保留题目索引、答案与解析，需要看原卷时再跳转网盘；日常刷题不依赖网盘，离线也能用。</p>
    </div>

    <div className="privacy-section">
      <h2>七、「我」页面</h2>
      <ul>
        <li><b>阅读时长</b>：按单份资料分别计时，每行记录即入口，按下即回到上次阅读位置继续累计</li>
        <li><b>在读与读完</b>：展示阅读进度，读完的资料自动归入已读</li>
        <li><b>笔记</b>：汇总全部笔记，支持按资料筛选</li>
        <li><b>最近删除</b>：误删内容可在此恢复，清空后不可恢复</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>八、数据备份与迁移</h2>
      <p>全部数据保存于应用私有目录。更换设备前，应通过资料卡片的导出功能将重要文件另存至其他存储介质。</p>
      <p>卸载本应用将同时删除全部本地数据，卸载前应完成导出。</p>
    </div>

    <div className="privacy-section">
      <h2>九、常见问题</h2>
      <ul>
        <li><b>PDF 无法打开或显示空白</b>：应先确认文件本身完整；加密文件需输入密码；仍无法打开时可通过系统「其他应用打开」交由第三方阅读器处理</li>
        <li><b>录音无声音</b>：请确认已授予麦克风权限，且麦克风未被其他应用占用</li>
        <li><b>悬浮字幕不显示</b>：需在系统设置中授予「显示在其他应用上层」权限，各厂商名称略有差异</li>
        <li><b>录音中途中断</b>：应用长时间处于后台可能被系统回收，建议录音期间保持应用在前台运行或允许后台运行</li>
        <li><b>阅读时长显示为零</b>：仅在阅读界面实际停留时累计，其他页面不计时</li>
      </ul>
    </div>

    <div className="privacy-section">
      <h2>十、技术支持</h2>
      <p>使用中遇到问题，可通过微信公众号「{CONTACT_WECHAT_OFFICIAL}」留言，或发送邮件至 {CONTACT_EMAIL}。</p>
      <p className="privacy-foot">资料哭 · 友友校园 · 杨志胜 · 版本 v{__APP_VERSION__}</p>
    </div>
  </>
}
