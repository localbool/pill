// A line closed as the sentence it is, in the language it is written in: what the hub said stays English, and what the
// app says beside it may be Chinese.

import { asSentence as closedInEnglish } from "../../shell/refusals";

/** Closed already in Chinese, a quote or bracket after it allowed: "请重试。", "它说“不行。”" */
const CLOSED = /[。！？…]["”’」』）)\]]*$/;
/** Ends in a Chinese word, so it takes a Chinese stop: "未断开连接". */
const HAN_END = /\p{Script=Han}["”’」』）)\]]*$/u;

export function asSentence(text: string): string {
  const said = text.trim();
  return CLOSED.test(said) ? said : HAN_END.test(said) ? `${said}。` : closedInEnglish(said);
}
