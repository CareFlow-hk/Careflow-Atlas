import { useState } from 'react';
import { ArrowDown, ArrowRight, ChartNoAxesColumn, Check, CircleCheck, CirclePause, Info, LockKeyhole, UsersRound } from 'lucide-react';
import { useWorkspace } from '../app/store';
import type { OutreachSnapshot } from '../domain/types';
import {
  PEOPLE, TOUR_COPY, TOUR_STEPS, demoPractice, districtPicture, feedbackFor, taskPicture, togglePractice,
  type Practice, type TourStep,
} from './managerTour';
import './demoTeam.css';

/**
 * 管理员试用页的内容：一个虚构街区、一个虚构团队和可选的导览。
 * 规则都在 managerTour.ts，这里只负责画出来。
 */

// 这些临时开关只存在于本页：没有账号编号，也不连到真实名单、真实设定或其他试用页。
// snapshot 平时取自本页内存里的工作区；传入时只用于静态渲染核对数字。
export function DemoTeam({ tour, snapshot: given }: { tour: TourStep | null; snapshot?: OutreachSnapshot }) {
  const stored = useWorkspace(state => state.snapshot);
  const snapshot = given ?? stored;
  const [practice, setPractice] = useState<Practice>({ paused: [] });
  const shown = tour ? demoPractice(tour) : practice;
  const { buildings, tasks, withTasks } = districtPicture(snapshot);
  const available = PEOPLE.length - shown.paused.length;

  return <>
    <p className="demo-team__notice"><LockKeyhole size={17} aria-hidden="true" />僅供示範。名單與資料全屬虛構，重新整理或結束試用即重置，不會影響員工。</p>
    <section className={`trial-card${tour === 'overview' ? ' is-target' : ''}`} data-tour="overview" aria-labelledby="trial-overview-title">
      <h2 id="trial-overview-title"><ChartNoAxesColumn size={20} aria-hidden="true" />街區進度</h2>
      <dl className="trial-metrics">
        <div><dt>大廈數</dt><dd>{buildings}</dd></div>
        <div><dt>待跟進事項數</dt><dd>{tasks}</dd></div>
        <div><dt>有待辦的大廈數</dt><dd>{withTasks}</dd></div>
        <div><dt>可用員工數</dt><dd><span className="trial-metrics__pair">{available} <small>/ {PEOPLE.length}</small></span></dd></div>
      </dl>
      <p>按「開啟工作台」查看地圖、編輯大廈結構或跟進探訪。要回到這一頁，可在工作台的帳號選單按「團隊示範與設定」。</p>
    </section>
    <section className={`trial-card${tour === 'roster' || tour === 'suspend' || tour === 'resume' ? ' is-target' : ''}`} data-tour="roster" aria-labelledby="trial-roster-title">
      <h2 id="trial-roster-title"><UsersRound size={20} aria-hidden="true" />團隊示範<span className="trial-card__count">可用 {available} / {PEOPLE.length}</span></h2>
      <ul className="demo-team__list">
        {PEOPLE.map(name => {
          const off = shown.paused.includes(name);
          const note = shown.feedback?.name === name ? feedbackFor(name, shown.feedback.resuming) : '';
          const action = off ? '模擬恢復' : '模擬停用';
          return <li className={`demo-team__person${off ? ' is-paused' : ''}`} key={name}>
            <div className="demo-team__who">
              <strong>{name}</strong>
              <span className="demo-team__state">{off ? <CirclePause size={16} aria-hidden="true" /> : <CircleCheck size={16} aria-hidden="true" />}{off ? '已暫停' : '使用中'}</span>
              <p className="demo-team__feedback" role="status">{note}</p>
            </div>
            <button type="button" disabled={!!tour} aria-label={`${action} ${name}`} onClick={() => setPractice(current => togglePractice(current, name))}>{action}</button>
          </li>;
        })}
      </ul>
      <p className="demo-team__hint">{tour ? '導覽期間由「繼續」操作示範；退出導覽後可自行模擬。' : '試按「模擬停用」，觀察可用人數的變化。'}</p>
    </section>
  </>;
}

/** 两个角色各自能做什么的说明。选中哪一个只换这段文字，不改任何权限。 */
export function RoleExplainer({ tour }: { tour: TourStep | null }) {
  const [group, setGroup] = useState<'MEMBER' | 'ADMIN'>('MEMBER');
  return <section className={`trial-card${tour === 'resume' ? ' is-target' : ''}`} data-tour="roles" aria-labelledby="trial-roles-title">
    <h2 id="trial-roles-title">角色說明</h2>
    <div className="account-actions" role="group" aria-label="角色說明">
      {(['MEMBER', 'ADMIN'] as const).map(role => {
        const chosen = group === role;
        return <button type="button" key={role} aria-pressed={chosen} onClick={() => setGroup(role)}>
          {chosen && <Check size={16} aria-hidden="true" />}{role === 'MEMBER' ? '員工' : '管理員'}{chosen && <span className="trial-role__chosen">已選</span>}
        </button>;
      })}
    </div>
    <p>{group === 'MEMBER' ? '員工可新增大廈、樓層和單位，分拆劏房及記錄探訪；不能刪除任何資料，也不能管理帳號。'
      : '管理員可檢視團隊進度、管理大廈結構，並按機構授權管理帳號。'}</p>
    <p>切換說明不會改變權限。試用期間不提供真實邀請、密碼重設、登入記錄或資料同步。若想開啟更多功能，請與 CareFlow 項目組聯絡。</p>
  </section>;
}

/** 六屏导览卡，只有一个前进按钮；这里的任何按钮都不碰页面自己的开关。 */
export function ManagerTourCard({ step, onBack, onNext, onExit, snapshot: given }: {
  step: TourStep; onBack: () => void; onNext: () => void; onExit: () => void; snapshot?: OutreachSnapshot;
}) {
  const stored = useWorkspace(state => state.snapshot);
  const snapshot = given ?? stored;
  const copy = TOUR_COPY[step];
  const index = TOUR_STEPS.indexOf(step);
  const demo = copy.kind === 'demo';
  const picture = step === 'workspace' ? taskPicture(snapshot) : undefined;
  const total = String(TOUR_STEPS.length).padStart(2, '0');
  return <aside className="manager-tour" aria-label="管理員導覽">
    <div className="manager-tour__copy" aria-live="polite">
      <p className="manager-tour__step">管理員導覽 · {String(index + 1).padStart(2, '0')} / {total}</p>
      <span className={`manager-tour__tag${demo ? ' is-demo' : ''}`}>{demo ? <ArrowDown size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />}{demo ? '示範操作' : '功能介紹'}</span>
      <h2 className="manager-tour__title">{copy.title}</h2>
      <p className="manager-tour__body">{copy.body}</p>
    </div>
    {step === 'workspace' && (picture
      ? <dl className="manager-tour__task">
        <div><dt>大廈</dt><dd>{picture.building}</dd></div>
        <div><dt>分間</dt><dd>{picture.place}</dd></div>
        <div><dt>負責人</dt><dd>{picture.assignee}</dd></div>
        <div><dt>限期</dt><dd>{picture.due}</dd></div>
      </dl>
      : <p className="manager-tour__empty">這個街區目前沒有待跟進事項。</p>)}
    <p className="manager-tour__hint">{copy.next}</p>
    <div className="manager-tour__foot">
      <button type="button" onClick={onBack} disabled={index === 0}>上一步</button>
      <button type="button" onClick={onExit}>退出導覽</button>
      <button type="button" className="manager-tour__next" onClick={onNext}>繼續<ArrowRight size={16} aria-hidden="true" /></button>
    </div>
  </aside>;
}
