/*
 * 导览的「重看」信号：MemberPreview（父）→ App（子）之间只走这一条路。
 *
 * 账号对象的 `preview.guide` 由 TrialGate 决定（新扫码＝1，同网络刷新＝0，网络变化时＋1），
 * 那是「环境变了」的信号；同事自己按的「重看導覽」不能混在同一个数字里——
 * 导览进行中网络变化不能打断进度，而「重看導覽」随时要能从第 1 屏重来。
 * 账号上下文的类型由别人拥有、不能加字段，所以这里用一个只读 context 传重看次数。
 */
import { createContext, useContext } from 'react';

export interface MemberTourSignal {
  /** 同事按「重看導覽」的次数；每按一次加一。 */
  replaySeq: number;
}

export const MemberTourSignalContext = createContext<MemberTourSignal | undefined>(undefined);

export function useMemberTourSignal(): MemberTourSignal | undefined {
  return useContext(MemberTourSignalContext);
}
