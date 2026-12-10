import { useEffect, useState } from 'react'
import { ChevronLeft, Megaphone, MessageCircle, Share2 } from 'lucide-react'
import { loadNotices, markNoticeRead, type Notice } from './lib/messages'
import { shareText } from './lib/shareText'

const two = (value: number) => String(value).padStart(2, '0')

const clock = (at: number) => {
  const date = new Date(at)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return `${two(date.getHours())}:${two(date.getMinutes())}`
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

const fullTime = (at: number) => {
  const date = new Date(at)
  return `${date.getFullYear()}/${two(date.getMonth() + 1)}/${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** 界面里已经留了入口、但 1.0 还没做的功能。 */
const COMING = [
  { name: '私信与通知推送', note: '2.0 开放' },
  { name: '悬浮字幕自动翻译', note: '尚未开发' },
  { name: '悬浮字幕在线模型与模型切换', note: '尚未开发' },
  { name: '账号登录与云端同步', note: '2.0 开放' },
  { name: '在线题库更新与资料同步', note: '2.0 开放' },
]

export function MessageCenter({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<'notice' | 'dm'>('notice')
  const [notices, setNotices] = useState<Notice[]>(loadNotices)
  const [openNotice, setOpenNotice] = useState<Notice | null>(null)
  const [toast, setToast] = useState('')

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 1800)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const back = (event: Event) => {
      event.preventDefault()
      if (openNotice) { setOpenNotice(null); return }
      onBack()
    }
    window.addEventListener('library-back', back)
    return () => window.removeEventListener('library-back', back)
  }, [openNotice, onBack])

  const readNotice = (notice: Notice) => {
    markNoticeRead(notice.id)
    setNotices(loadNotices())
    setOpenNotice({ ...notice, read: true })
  }

  const share = async (notice: Notice) => {
    const result = await shareText(`${notice.title}\n\n${notice.body}`, notice.title)
    setToast(result === 'shared' ? '已打开分享' : result === 'copied' ? '已复制' : '分享失败')
  }

  if (openNotice) return <section className="msg-page">
    <header className="msg-head msg-head-detail">
      <button type="button" className="msg-back" aria-label="返回" onClick={() => setOpenNotice(null)}><ChevronLeft size={22} /></button>
      <h1>通知</h1>
      <span className="msg-hold" />
    </header>
    <article className="notice-detail">
      <p className="notice-kicker">团队公告</p>
      <h1>{openNotice.title}</h1>
      <p className="notice-meta">{openNotice.from} · {fullTime(openNotice.at)}</p>
      <div className="notice-body">{openNotice.body}</div>
    </article>
    <div className="notice-actions">
      <button type="button" className="button button-primary" onClick={() => void share(openNotice)}>
        <Share2 size={17} />分享到微信
      </button>
    </div>
    {toast && <div className="msg-toast">{toast}</div>}
  </section>

  const unreadNotices = notices.filter(item => !item.read).length

  return <section className="msg-page">
    <header className="msg-head">
      <button type="button" className="msg-back" aria-label="返回" onClick={onBack}><ChevronLeft size={22} /></button>
      <div className="msg-switch" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'notice'} className={tab === 'notice' ? 'active' : ''} onClick={() => setTab('notice')}>
          通知{unreadNotices > 0 && <i />}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'dm'} className={tab === 'dm' ? 'active' : ''} onClick={() => setTab('dm')}>
          私信
        </button>
      </div>
      <span className="msg-hold" />
    </header>

    {tab === 'notice' ? <div className="msg-list">
      {notices.length === 0 && <div className="msg-empty"><Megaphone size={30} /><p>还没有通知</p></div>}
      {notices.map(item => <button type="button" className={`msg-row${item.read ? '' : ' unread'}`} key={item.id} onClick={() => readNotice(item)}>
        <span className="msg-avatar"><Megaphone size={20} /></span>
        <span className="msg-main">
          <b>{item.title}</b>
          <small>{item.body.replace(/\n+/g, ' ')}</small>
        </span>
        <span className="msg-side"><time>{clock(item.at)}</time>{!item.read && <i />}</span>
      </button>)}
    </div> : <div className="msg-coming">
      <span className="msg-coming-icon"><MessageCircle size={28} /></span>
      <h2>私信功能尚未开发</h2>
      <p>2.0 版本会开放私信与通知推送，课程提醒、版本更新和活动通知会直接发到这里。敬请期待。</p>
      <div className="msg-coming-card">
        <b>已有入口 / 规划中，尚未开发</b>
        {COMING.map((item, index) => <div className="msg-coming-row" key={item.name}>
          <span>{index + 1}</span>
          <p>{item.name}</p>
          <em>{item.note}</em>
        </div>)}
      </div>
      <p className="msg-coming-foot">1.0 现在能用的是书架、课表、离线录音转写和真题练习。</p>
    </div>}

    {toast && <div className="msg-toast">{toast}</div>}
  </section>
}
