/**
 * 阶段枚举：状态机的基础，写死在文件里。
 *
 * 单独一个模块，是因为读路径也要认它（「这个项目被放弃了吗」「该进收尾了吗」），
 * 而读路径不该为了一个枚举去 import 状态机。
 */

export const PHASE = {
  planning: 'planning',
  awaitingApproval: 'awaiting-approval',
  executing: 'executing',
  acceptance: 'acceptance',
  abandoned: 'abandoned',
}

/** 收尾验收的记录挂在什么编号下 —— 它不是计划里的部分。 */
export const ACCEPTANCE_ID = 'AC'