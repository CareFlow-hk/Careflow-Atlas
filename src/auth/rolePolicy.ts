export const permissionLabels = {
  directory: '查看機構帳號名單',
  profiles: '查看名單上的姓名及電郵',
  invite: '邀請成員',
  editRoles: '更改角色及姓名、邀請管理員',
  changeStatus: '啟用或停用帳號',
  resetPasswords: '重新邀請或重設他人密碼',
  audit: '查看機構操作及登入記錄',
  manageKey: '管理機構密語及清空工作區',
  changePassword: '修改自己的密碼',
  devices: '查看自己的登入裝置',
  revokeDevices: '登出其他裝置',
};
export type Permission = keyof typeof permissionLabels;
export type Rights = Partial<Record<Permission, boolean>>;
export interface Policy { rights: Rights; revision: number }
export type Policies = Record<'ADMIN' | 'MEMBER', Policy>;
export const needs: Partial<Record<Permission, Permission>> = {
  profiles: 'directory', invite: 'profiles', editRoles: 'profiles', changeStatus: 'profiles',
  resetPasswords: 'profiles', revokeDevices: 'devices',
};
export const permissionKeys = Object.keys(permissionLabels) as Permission[];

export function toggleRight(rights: Rights, key: Permission, enabled: boolean): Rights {
  const next = { ...rights, [key]: enabled };
  // Parents precede their children. Revoking directory also clears profile-dependent writes.
  for (const item of permissionKeys) {
    const parent = needs[item];
    if (parent && !next[parent] && item in next) next[item] = false;
  }
  return next;
}
