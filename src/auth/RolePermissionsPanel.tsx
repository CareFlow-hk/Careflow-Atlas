import { useState } from 'react';
import { api } from './api';
import { needs, permissionKeys, permissionLabels, toggleRight, type Policies, type Policy } from './rolePolicy';

interface Institution { id: string; name: string; policies: Policies }

export function RolePermissionsPanel({ orgs, onSaved }: {
  orgs: Institution[];
  onSaved: (orgId: string, role: keyof Policies, policy: Policy) => void;
}) {
  const [selected, select] = useState('');
  const [role, setRole] = useState<keyof Policies>('ADMIN');
  const org = orgs.find(o => o.id === selected) ?? orgs[0];
  const [draft, setDraft] = useState<Policy>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!org?.policies) return null;
  const policy = draft ?? org.policies[role];
  const rights = policy.rights;
  const changed = permissionKeys.filter(k => rights[k] !== org.policies[role].rights[k]);
  const reset = () => { setDraft(undefined); setMessage(''); };
  const save = async () => {
    setBusy(true); setMessage('');
    try {
      const value = await api<Policy>('/admin/role-permissions', 'PUT', { orgId: org.id, role, ...policy });
      onSaved(org.id, role, value);
      setDraft(undefined);
      setMessage('權限已儲存。');
    } catch (e) { setMessage(e instanceof Error ? e.message : '未能儲存權限。'); }
    finally { setBusy(false); }
  };
  return <section className="account-policy" aria-labelledby="policy-title">
    <h2 id="policy-title">角色權限</h2>
    <p>按機構設定帳號操作權限。平台管理員不受這些設定限制。掃碼示範不提供帳號管理功能。</p>
    <div className="policy-filters">
      <label>機構<select disabled={busy || !!changed.length} value={org.id} onChange={e => { reset(); select(e.target.value); }}>
        {orgs.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select></label>
      <label>角色<select disabled={busy || !!changed.length} value={role} onChange={e => { reset(); setRole(e.target.value as keyof Policies); }}>
        <option value="ADMIN">機構管理員</option><option value="MEMBER">員工</option>
      </select></label>
    </div>
    {org.id === 'org-trial' && <p className="policy-note">試用帳號僅可獲授匿名檢視權限。掃碼試用只會顯示虛構團隊，無法管理實際帳號。</p>}
    <div className="policy-grid">{permissionKeys.filter(key => key in rights).map(key => {
      const parent = needs[key];
      const restricted = org.id === 'org-trial' && key !== 'directory' && key !== 'audit';
      const blocked = restricted || (parent && !rights[parent]);
      return <label key={key} className={blocked ? 'is-locked' : ''}>
        <input type="checkbox" checked={!!rights[key]} disabled={busy || !!blocked} onChange={e => {
          setMessage(''); setDraft({ ...policy, rights: toggleRight(rights, key, e.target.checked) });
        }} />
        <span>{permissionLabels[key]}{!restricted && blocked && parent && <small>須先開啟「{permissionLabels[parent]}」</small>}</span>
      </label>;
    })}</div>
    {changed.length > 0 && <p>{changed.length} 項未儲存。{changed.some(k => !rights[k]) && '收回權限時，該角色的使用者須重新登入。'}請先儲存或取消，再切換機構或角色。</p>}
    <div className="account-actions">
      <button className="policy-save" disabled={!changed.length || busy} onClick={() => void save()}>{busy ? '儲存中…' : '儲存權限'}</button>
      {changed.length > 0 && <button disabled={busy} onClick={reset}>取消</button>}
      {message && <p role="status">{message}</p>}
    </div>
  </section>;
}
