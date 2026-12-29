import { useState } from 'react';
import { ChartNoAxesColumn, LockKeyhole, UsersRound } from 'lucide-react';
import { useWorkspace } from '../app/store';
import { getOpenFollowUps } from '../domain/types';
import './demoTeam.css';

const people = ['示範員工 A', '示範員工 B', '示範員工 C'];

// These temporary switches exist only in the card. They have neither account IDs
// nor any connection to the directory, real settings or another trial tab.
export function DemoTeam() {
  const snapshot = useWorkspace(state => state.snapshot);
  const [paused, setPaused] = useState<string[]>([]);
  const [message, setMessage] = useState('試按「模擬停用」，觀察可用人數的變化。');
  const [group, setGroup] = useState<'MEMBER' | 'ADMIN'>('MEMBER');
  const tasks = snapshot ? getOpenFollowUps(snapshot) : [];
  const toggle = (name: string) => {
    const resuming = paused.includes(name);
    setPaused(resuming ? paused.filter(item => item !== name) : [...paused, name]);
    setMessage(name + (resuming ? ' 已在此頁恢復。' : ' 已在此頁暫停。') + '其他人仍可正常使用。');
  };

  return <div className="demo-team">
    <p className="demo-team__notice"><LockKeyhole size={17} aria-hidden="true" />僅供示範。名單與資料全屬虛構，重新整理或結束試用即重置，不會影響員工。</p>
    <section>
      <h2><ChartNoAxesColumn size={20} />街區進度</h2>
      <dl>
        <div><dt>大廈</dt><dd>{snapshot?.buildings.length ?? 0}</dd></div>
        <div><dt>待跟進事項</dt><dd>{tasks.length}</dd></div>
        <div><dt>可用員工</dt><dd>{people.length - paused.length} <small>/ {people.length}</small></dd></div>
      </dl>
      <p>按「開啟工作台」查看地圖、編輯大廈結構或跟進探訪。從右上角帳號選單可返回「團隊示範與設定」。</p>
    </section>
    <section>
      <h2><UsersRound size={20} />團隊示範</h2>
      {people.map(name => <div className="demo-team__person" key={name}>
        <strong>{name}</strong><span>{paused.includes(name) ? '已暫停' : '使用中'}</span>
        <button onClick={() => toggle(name)}>{paused.includes(name) ? '模擬恢復' : '模擬停用'}</button>
      </div>)}
      <p role="status">{message}</p>
    </section>
    <section>
      <h2>角色權限示範</h2>
      <div className="account-actions">{(['MEMBER','ADMIN'] as const).map(role =>
        <button key={role} aria-pressed={group === role} onClick={() => setGroup(role)}>{role === 'MEMBER' ? '員工' : '管理員'}</button>)}</div>
      <p>{group === 'MEMBER' ? '員工可新增大廈、分拆單位及記錄探訪，不能刪除樓層或合併劏房。'
        : '管理員可檢視團隊進度、管理大廈結構，並按機構授權管理帳號。'}</p>
      <p>試用期間不提供真實邀請、密碼重設、登入記錄或資料同步。若想開啟更多功能，請與 CareFlow 項目組聯絡。</p>
    </section>
  </div>;
}
